import { randomBytes } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { KpError } from "../errors.ts";
import { SCHEMA_VERSION } from "../schema/common.ts";
import { EventBody, type FeedbackEvent, type Round } from "../schema/files.ts";
import { parse } from "../schema/parse.ts";
import { type CheckIssue, type Result, type Summary, tools } from "../schema/tools.ts";
import { appendJsonl, readJson, readJsonl, resolveTwinPath, writeAtomic } from "./files.ts";
import { withLock } from "./project.ts";
import { assertNoScript } from "./render.ts";
import type { ApiRequest, Daemon } from "./server.ts";
import {
  checkFiles,
  commitManualEdits,
  commitVersion,
  type In,
  type Out,
  readLayered,
  sha256,
  textOf,
  twinDir,
  writeFiles,
} from "./twin.ts";

const MAX_WAIT_S = 45; // Under every client's tool timeout (engineering.md, plan "Verified").
const DEFAULT_WAIT_S = 40;
const POLL_MS = 250;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const ROUND_API = /^\/api\/rounds\/([0-9a-f]{12})\/(r-\d{8}-[a-z2-7]{6})(\/events)?$/;
const OWNER = { kind: "owner" } as const;

const roundDir = (root: string, id: string) => join(root, "kostprobe", "rounds", id);
const roundPath = (root: string, id: string) => join(roundDir(root, id), "round.json");
const feedbackPath = (root: string, id: string) => join(roundDir(root, id), "feedback.jsonl");
/** An item's changed and new files, laid over `twin/` (spec §1). */
export const branchDir = (root: string, id: string, item: string): string =>
  join(roundDir(root, id), "branches", item);

function newRoundId(): string {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const rand = [...randomBytes(6)].map((b) => BASE32[b & 31]).join("");
  return `r-${day}-${rand}`;
}

export async function loadRound(root: string, id: string): Promise<Round> {
  if (!(await stat(roundPath(root, id)).catch(() => undefined)))
    throw new KpError(
      "E_NOT_FOUND",
      `Round ${id} not found.`,
      "Call list_rounds to see this project's rounds.",
    );
  return readJson(roundPath(root, id), "round");
}

const readEvents = (root: string, id: string): Promise<FeedbackEvent[]> =>
  readJsonl(feedbackPath(root, id), "feedback");

/** What the reviewer has said so far (spec §3 `Summary`). The last pick, reason and answer win. */
export function summarize(events: readonly FeedbackEvent[]): Summary {
  let picked: string | undefined;
  const votes: Record<string, number> = {};
  const reasons = new Map<string, Summary["reasons"][number]>();
  const answers: Record<string, unknown> = {};
  const voteIds = new Set<string>();
  for (const e of events) {
    switch (e.type) {
      case "pick":
        picked = e.itemId;
        break;
      case "reason":
        reasons.set(e.itemId, {
          itemId: e.itemId,
          chips: e.chips,
          ...(e.note !== undefined && { note: e.note }),
        });
        break;
      case "answer":
        answers[e.questionId] = e.optionIds ?? e.text;
        break;
      case "vote":
        if (voteIds.has(e.voteId)) break;
        voteIds.add(e.voteId);
        votes[e.itemId] = (votes[e.itemId] ?? 0) + 1;
        break;
      case "tweak":
      case "submit":
      case "cancel":
        break;
    }
  }
  return {
    ...(picked !== undefined && { picked }),
    votes,
    reasons: [...reasons.values()],
    answers,
  };
}

/** Votes from share links, oldest first (deduped when they are appended). */
function guestVotesOf(events: readonly FeedbackEvent[]): Result["guestVotes"] {
  return events.flatMap((e) =>
    e.type === "vote" && e.reviewer.kind === "guest"
      ? [
          {
            name: e.reviewer.name,
            itemId: e.itemId,
            ...(e.comment !== undefined && { comment: e.comment }),
          },
        ]
      : [],
  );
}

/** The decision, once submitted. Tweaks stay empty until the tweak panel (P3-2). */
function resultOf(events: readonly FeedbackEvent[]): Result | undefined {
  const summary = summarize(events);
  let direction: Result["direction"] | undefined;
  for (const e of events) if (e.type === "submit") direction = e.direction;
  if (direction === undefined || summary.picked === undefined) return undefined;
  return {
    ...summary,
    direction,
    winner: summary.picked,
    tweaks: [],
    guestVotes: guestVotesOf(events),
  };
}

/** A vote polled from the share Worker's `/api/votes` (spec §7). */
export interface GuestVote {
  voteId: string;
  itemId: string;
  name: string;
  comment?: string | undefined;
  at: string;
}

/** Owner events from the review UI must fit the round they're posted to. */
function checkEvent(round: Round, events: readonly FeedbackEvent[], e: EventBody): void {
  const bad = (message: string, hint: string) => new KpError("E_SCHEMA", message, hint);
  if (e.type === "vote") throw bad("Votes come only from share links.", "Post a pick instead.");
  if (e.type === "tweak")
    throw bad(
      "Tweaks aren't supported yet (they come with the tweak panel).",
      "Describe the change in a reason note instead.",
    );
  const items = new Set(["current", ...round.items.map((i) => i.id)]);
  if ((e.type === "pick" || e.type === "reason") && !items.has(e.itemId))
    throw bad(
      `Round ${round.id} has no item ${e.itemId}.`,
      `Use one of: ${[...items].join(", ")}.`,
    );
  if (e.type === "answer" && !round.questions?.some((q) => q.id === e.questionId))
    throw bad(`Round ${round.id} has no question ${e.questionId}.`, "Answer one of its questions.");
  if (e.type === "submit" && summarize(events).picked === undefined)
    throw new KpError(
      "E_ROUND_STATE",
      "Nothing is picked yet.",
      "Pick an option (or current) before submitting.",
    );
}

const notOpen = (r: Round, action: string) =>
  new KpError(
    "E_ROUND_STATE",
    `Round ${r.id} is ${r.status}, so it can't be ${action}.`,
    "Only open rounds take this; call list_rounds to see the open ones.",
  );

/**
 * Rounds (spec §2.4, §2.5, §3): the round tools, the UI's `/api/rounds` routes, and the count
 * of open rounds. Files are the truth; the open set is a cache rebuilt per project on first use.
 */
export function createRounds(daemon: () => Daemon) {
  const open = new Map<string, Set<string>>(); // project root → open round ids
  const scanned = new Set<string>();

  function remember(root: string, r: Round): void {
    const ids = open.get(root) ?? new Set();
    if (r.status === "open") ids.add(r.id);
    else ids.delete(r.id);
    open.set(root, ids);
  }

  async function announce(root: string, r: Round): Promise<void> {
    remember(root, r);
    const projectId = await daemon().registerProject(root);
    daemon().broadcast("round", { projectId, roundId: r.id, status: r.status });
  }

  async function save(root: string, r: Round): Promise<void> {
    await writeAtomic(roundPath(root, r.id), `${JSON.stringify(r, null, 2)}\n`);
    await announce(root, r);
  }

  /** Every round of a project, newest first. A directory without `round.json` is skipped. */
  async function all(root: string): Promise<Round[]> {
    const dirs = await readdir(join(root, "kostprobe", "rounds")).catch(() => []);
    const rounds: Round[] = [];
    for (const d of dirs) {
      if (!(await stat(roundPath(root, d)).catch(() => undefined))) continue;
      const r = await readJson(roundPath(root, d), "round");
      remember(root, r);
      rounds.push(r);
    }
    return rounds.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async function append(root: string, id: string, e: EventBody): Promise<void> {
    const event = { schemaVersion: SCHEMA_VERSION, at: new Date().toISOString(), reviewer: OWNER };
    await appendJsonl(feedbackPath(root, id), { ...event, ...e });
  }

  function startRound(root: string, input: In<"start_round">): Promise<Out<"start_round">> {
    return withLock(root, async () => {
      const issues: CheckIssue[] = [];
      for (const item of input.items) {
        for (const f of item.files) {
          const t = textOf(f);
          if (t !== undefined) assertNoScript(t, f.path);
        }
        for (const i of await checkFiles(root, item.files, [item.entry]))
          issues.push({ ...i, message: `option ${item.id}: ${i.message}` });
      }
      const errors = issues.filter((i) => i.severity === "error");
      if (errors.length > 0)
        throw new KpError(
          "E_CHECK",
          `The options have ${errors.length} check error(s); no round was created.`,
          `Fix these, then call start_round again: ${errors
            .map((i) => `[${i.rule}${i.path === undefined ? "" : ` ${i.path}`}] ${i.message}`)
            .join("; ")}`,
        );

      const baseVersion = await commitManualEdits(root);
      const id = newRoundId();
      const items: Round["items"] = [];
      for (const item of input.items) {
        const files: Round["items"][number]["files"] = {};
        for (const f of item.files) {
          const base = await readLayered([twinDir(root)], f.path);
          files[f.path] = { baseHash: base ? sha256(base) : null };
        }
        await writeFiles(branchDir(root, id, item.id), item.files);
        const { label, bet, entry } = item;
        items.push({ id: item.id, label, bet, files, entry });
      }
      const round: Round = {
        schemaVersion: SCHEMA_VERSION,
        id,
        createdAt: new Date().toISOString(),
        status: "open",
        title: input.title,
        brief: input.brief,
        baseVersion,
        items,
        recommended: input.recommended,
        ...(input.questions !== undefined && { questions: input.questions }),
      };
      await save(root, round);
      const projectId = await daemon().registerProject(root);
      const { port, token } = daemon().lock;
      // The UI reads the token from the fragment, which never reaches a server (spec §4).
      const url = `http://127.0.0.1:${port}/r/${projectId}/${id}#t=${token}`;
      return { roundId: id, url, warnings: issues };
    });
  }

  async function awaitFeedback(
    root: string,
    input: In<"await_feedback">,
  ): Promise<Out<"await_feedback">> {
    const wait = Math.min(input.maxWaitSeconds ?? DEFAULT_WAIT_S, MAX_WAIT_S);
    const deadline = Date.now() + wait * 1000;
    for (;;) {
      const r = await loadRound(root, input.roundId);
      const left = deadline - Date.now();
      if (r.status !== "open" || left <= 0) {
        const events = await readEvents(root, r.id);
        const result =
          r.status === "complete" || r.status === "merged" ? resultOf(events) : undefined;
        if (result) return { status: r.status as "complete" | "merged", result };
        return { status: r.status === "open" ? "pending" : r.status, partial: summarize(events) };
      }
      await sleep(Math.min(POLL_MS, left));
    }
  }

  function cancelRound(root: string, input: In<"cancel_round">): Promise<Out<"cancel_round">> {
    return withLock(root, async () => {
      const r = await loadRound(root, input.roundId);
      if (r.status !== "open") throw notOpen(r, "cancelled");
      await append(root, r.id, { type: "cancel" });
      await save(root, { ...r, status: "cancelled" });
      return { status: "cancelled" };
    });
  }

  function mergeRound(root: string, input: In<"merge_round">): Promise<Out<"merge_round">> {
    return withLock(root, async () => {
      const r = await loadRound(root, input.roundId);
      if (r.status !== "complete")
        throw new KpError(
          "E_ROUND_STATE",
          `Round ${r.id} is ${r.status}, so it can't be merged.`,
          "Only complete rounds merge; call await_feedback until the round is complete.",
        );
      const winner = input.itemId ?? resultOf(await readEvents(root, r.id))?.winner;
      const item = r.items.find((i) => i.id === winner);
      if (winner !== "current" && !item)
        throw new KpError(
          "E_SCHEMA",
          `Round ${r.id} has no item ${winner}.`,
          `Use one of: current, ${r.items.map((i) => i.id).join(", ")}.`,
        );
      let version = r.baseVersion;
      if (item) {
        const twin = twinDir(root);
        const changed: string[] = [];
        for (const [p, { baseHash }] of Object.entries(item.files)) {
          const now = await readLayered([twin], p);
          if ((now ? sha256(now) : null) !== baseHash) changed.push(p);
        }
        if (changed.length > 0)
          throw new KpError(
            "E_BASE_CHANGED",
            `${changed.length} twin file(s) changed since round ${r.id} was started.`,
            `Changed: ${changed.join(", ")}. Read them with twin_read, then start a new round.`,
          );
        await commitManualEdits(root);
        const branch = branchDir(root, r.id, item.id);
        for (const p of Object.keys(item.files))
          await writeAtomic(
            await resolveTwinPath(twin, p),
            await readFile(await resolveTwinPath(branch, p)),
          );
        version = await commitVersion(root, { roundId: r.id });
      }
      await save(root, { ...r, status: "merged" });
      return { version };
    });
  }

  async function getRound(root: string, input: In<"get_round">): Promise<Out<"get_round">> {
    const round = await loadRound(root, input.roundId);
    return { round, summary: summarize(await readEvents(root, round.id)) };
  }

  async function listRounds(root: string, input: In<"list_rounds">): Promise<Out<"list_rounds">> {
    const rounds = (await all(root)).filter((r) => !input.status || r.status === input.status);
    return {
      rounds: rounds
        .slice(0, input.limit ?? 10)
        .map(({ id, title, status, createdAt }) => ({ id, title, status, createdAt })),
    };
  }

  /** `POST …/events`: record one owner event; `submit` completes and `cancel` cancels the round. */
  function postEvent(root: string, id: string, e: EventBody): Promise<void> {
    return withLock(root, async () => {
      const r = await loadRound(root, id);
      if (r.status !== "open") throw notOpen(r, "given feedback");
      checkEvent(r, await readEvents(root, id), e);
      await append(root, id, e);
      const status =
        e.type === "submit" ? "complete" : e.type === "cancel" ? "cancelled" : r.status;
      if (status === r.status) await announce(root, r);
      else await save(root, { ...r, status });
    });
  }

  /**
   * Append polled guest votes to an open round as `vote` events, skipping `voteId`s it already has
   * and items it doesn't have. Returns how many were added.
   */
  function addVotes(root: string, id: string, votes: readonly GuestVote[]): Promise<number> {
    return withLock(root, async () => {
      const r = await loadRound(root, id);
      if (r.status !== "open") return 0;
      const events = await readEvents(root, id);
      const seen = new Set(events.flatMap((e) => (e.type === "vote" ? [e.voteId] : [])));
      const items = new Set(["current", ...r.items.map((i) => i.id)]);
      let added = 0;
      for (const v of votes) {
        if (seen.has(v.voteId) || !items.has(v.itemId)) continue;
        seen.add(v.voteId);
        await appendJsonl(feedbackPath(root, id), {
          schemaVersion: SCHEMA_VERSION,
          at: v.at,
          reviewer: { kind: "guest", name: v.name, via: "share" },
          type: "vote",
          voteId: v.voteId,
          itemId: v.itemId,
          ...(v.comment !== undefined && { comment: v.comment }),
        });
        added++;
      }
      if (added > 0) await announce(root, r);
      return added;
    });
  }

  /** Record a round's share link in `round.json`. */
  function setShare(root: string, id: string, share: NonNullable<Round["share"]>): Promise<void> {
    return withLock(root, async () => save(root, { ...(await loadRound(root, id)), share }));
  }

  /**
   * `{ round, summary, guestVotes, project, prototypes, viewport, locale? }` for the round view
   * (spec §4).
   */
  async function view(projectId: string, root: string, id: string) {
    const round = await loadRound(root, id);
    const events = await readEvents(root, id);
    const summary = summarize(events);
    const url = (context: string, screen: string) =>
      daemon().prototypeUrl(projectId, context, screen);
    const entry = round.items.find((i) => i.id === round.recommended)?.entry ?? "";
    const prototypes: Record<string, string> = { current: url("current", entry) };
    for (const i of round.items) prototypes[i.id] = url(`${round.id}:${i.id}`, i.entry);
    const { viewport, locale } = await readJson(join(root, "kostprobe", "config.json"), "config");
    return {
      round,
      summary,
      guestVotes: guestVotesOf(events),
      project: basename(root),
      prototypes,
      viewport,
      ...(locale !== undefined && { locale }),
    };
  }

  async function api(req: ApiRequest): Promise<unknown> {
    const projects = daemon().projects;
    if (req.method === "GET" && req.path === "/api/rounds") {
      const raw = req.query.get("status");
      const status =
        raw === null ? undefined : parse(tools.list_rounds.input.shape.status, raw, "status");
      const rounds = [];
      for (const [projectId, root] of projects)
        for (const r of await all(root))
          if (!status || r.status === status)
            rounds.push({
              projectId,
              project: basename(root),
              id: r.id,
              title: r.title,
              status: r.status,
              createdAt: r.createdAt,
              ...(r.sessionLabel !== undefined && { sessionLabel: r.sessionLabel }),
            });
      return { rounds: rounds.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)) };
    }
    const m = ROUND_API.exec(req.path);
    if (!m) return undefined;
    const [, projectId = "", id = "", events] = m;
    const root = projects.get(projectId);
    if (!root)
      throw new KpError(
        "E_NOT_FOUND",
        `Unknown project ${projectId}.`,
        "The daemon has restarted since; open the round again from the agent's link.",
      );
    if (req.method === "GET" && !events) return view(projectId, root, id);
    if (req.method === "POST" && events) {
      await postEvent(root, id, parse(EventBody, await req.body(), "event"));
      return view(projectId, root, id);
    }
    return undefined;
  }

  return {
    tools: {
      start_round: startRound,
      await_feedback: awaitFeedback,
      cancel_round: cancelRound,
      get_round: getRound,
      list_rounds: listRounds,
      merge_round: mergeRound,
    },
    api,
    addVotes,
    setShare,
    openRounds: () => [...open.values()].reduce((n, s) => n + s.size, 0),
    /** Load a project's rounds into the open-round cache once (after a daemon restart). */
    async track(root: string): Promise<void> {
      if (scanned.has(root)) return;
      scanned.add(root);
      await all(root);
    },
  };
}
