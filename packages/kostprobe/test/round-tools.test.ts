import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJsonl } from "../src/daemon/files.ts";
import { Round } from "../src/schema/files.ts";
import { tools } from "../src/schema/tools.ts";
import { type Harness, harness } from "./helpers/mcp.ts";

let h: Harness;
beforeEach(async () => {
  h = await harness();
  await h.call("twin_write", {
    files: [{ path: "screens/home.html", html: '<h1 class="p-4">Home</h1>' }],
  });
});
afterEach(() => h.close());

const ROUND = {
  title: "Home header",
  brief: "Which header reads better?",
  items: [
    {
      id: "a",
      label: "Bold",
      bet: "A bigger title is clearer",
      entry: "home",
      files: [{ path: "screens/home.html", html: '<h1 class="p-6 text-2xl">Home</h1>' }],
    },
    {
      id: "b",
      label: "With intro",
      bet: "A short intro helps",
      entry: "intro",
      files: [{ path: "screens/intro.html", html: '<p class="p-[3px]">Hello</p>' }],
    },
  ],
  recommended: "a",
  questions: [{ id: "tone", kind: "text", prompt: "Tone?" }],
};

function errorOf(r: Awaited<ReturnType<Harness["call"]>>) {
  expect(r.isError).toBe(true);
  return r.structuredContent as { code: string; message: string; hint: string };
}

async function start(args: Record<string, unknown> = ROUND) {
  const r = await h.call("start_round", args);
  expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
  return tools.start_round.output.parse(r.structuredContent);
}

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${h.daemon.lock.port}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${h.daemon.lock.token}`, ...init.headers },
  });

const projectId = (url: string): string =>
  (/\/r\/([0-9a-f]{12})\//.exec(url) as RegExpExecArray)[1] as string;

const post = (url: string, roundId: string, body: unknown) =>
  api(`/api/rounds/${projectId(url)}/${roundId}/events`, {
    method: "POST",
    body: JSON.stringify(body),
  });

const awaitFeedback = async (roundId: string, maxWaitSeconds = 1) =>
  tools.await_feedback.output.parse(
    (await h.call("await_feedback", { roundId, maxWaitSeconds })).structuredContent,
  );

describe("start_round", () => {
  it("writes round.json and branch files and returns the review URL", async () => {
    const { roundId, url, warnings } = await start();
    expect(roundId).toMatch(/^r-\d{8}-[a-z2-7]{6}$/);
    expect(url).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${h.daemon.lock.port}/r/[0-9a-f]{12}/${roundId}#t=`),
    );
    expect(url.endsWith(h.daemon.lock.token)).toBe(true);
    expect(warnings).toEqual([
      expect.objectContaining({ rule: "off-token", severity: "warn", path: "screens/intro.html" }),
    ]);
    expect(warnings[0]?.message).toMatch(/^option b: /);

    const dir = join(h.root, "kostprobe/rounds", roundId);
    const round = Round.parse(JSON.parse(await readFile(join(dir, "round.json"), "utf8")));
    expect(round).toMatchObject({ status: "open", baseVersion: 1, recommended: "a" });
    expect(round.items[0]?.files["screens/home.html"]?.baseHash).toMatch(/^[0-9a-f]{64}$/);
    expect(round.items[1]?.files).toEqual({ "screens/intro.html": { baseHash: null } });
    expect(await readFile(join(dir, "branches/a/screens/home.html"), "utf8")).toContain("text-2xl");
    // The twin itself is untouched.
    const twin = await readFile(join(h.root, "kostprobe/twin/screens/home.html"), "utf8");
    expect(twin).not.toContain("text-2xl");
  });

  it("rejects an option with an error-severity issue with E_CHECK and creates no round", async () => {
    const bad = structuredClone(ROUND);
    (bad.items[1] as { files: unknown[] }).files = [
      { path: "screens/intro.html", html: '<a href="kp:screen/nowhere">x</a>' },
    ];
    const e = errorOf(await h.call("start_round", bad));
    expect(e.code).toBe("E_CHECK");
    expect(e.hint).toContain("[broken-link screens/intro.html] option b:");
    expect(await readdir(join(h.root, "kostprobe/rounds")).catch(() => [])).toEqual([]);

    const missingEntry = structuredClone(ROUND);
    (missingEntry.items[0] as { entry: string }).entry = "ghost";
    expect(errorOf(await h.call("start_round", missingEntry)).code).toBe("E_CHECK");
  });

  it("rejects scripts and bad input", async () => {
    const script = structuredClone(ROUND);
    (script.items[0] as { files: unknown[] }).files = [
      { path: "screens/home.html", html: "<button onclick=x()>" },
    ];
    expect(errorOf(await h.call("start_round", script)).code).toBe("E_SCRIPT");
    expect(errorOf(await h.call("start_round", { ...ROUND, recommended: "c" })).code).toBe(
      "E_SCHEMA",
    );
    const outside = structuredClone(ROUND);
    (outside.items[0] as { files: unknown[] }).files = [
      { path: "screens/../../round.json", html: "x" },
    ];
    expect(errorOf(await h.call("start_round", outside)).code).toBe("E_PATH");
  });
});

describe("await_feedback", () => {
  it("goes from pending with a partial summary to complete with the result", async () => {
    const { roundId, url } = await start();
    const t0 = Date.now();
    expect(await awaitFeedback(roundId)).toEqual({
      status: "pending",
      partial: { votes: {}, reasons: [], answers: {} },
    });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);

    for (const e of [
      { type: "pick", itemId: "a" },
      { type: "reason", itemId: "b", chips: ["too-busy"], note: "Too much" },
      { type: "pick", itemId: "b" },
      { type: "answer", questionId: "tone", text: "calm" },
    ])
      expect((await post(url, roundId, e)).status).toBe(200);
    const pending = await awaitFeedback(roundId);
    expect(pending.status).toBe("pending");
    expect(pending.partial?.picked).toBe("b");

    // A waiting call returns as soon as the human submits.
    const waiting = awaitFeedback(roundId, 30);
    const s = await post(url, roundId, { type: "submit", direction: "refine" });
    expect(s.status).toBe(200);
    const done = await waiting;
    expect(done).toEqual({
      status: "complete",
      result: {
        picked: "b",
        votes: {},
        reasons: [{ itemId: "b", chips: ["too-busy"], note: "Too much" }],
        answers: { tone: "calm" },
        direction: "refine",
        winner: "b",
        tweaks: [],
        guestVotes: [],
      },
    });

    const events = await readJsonl(
      join(h.root, "kostprobe/rounds", roundId, "feedback.jsonl"),
      "feedback",
    );
    expect(events.map((e) => e.type)).toEqual(["pick", "reason", "pick", "answer", "submit"]);
    expect(events[0]).toMatchObject({ schemaVersion: 1, reviewer: { kind: "owner" } });
    expect(events[0]?.at).toMatch(/^\d{4}-/);

    const again = await post(url, roundId, { type: "pick", itemId: "a" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe("E_ROUND_STATE");
  });

  it("caps the wait at 45 s", async () => {
    const { roundId } = await start();
    expect(errorOf(await h.call("await_feedback", { roundId, maxWaitSeconds: 46 })).code).toBe(
      "E_SCHEMA",
    );
    expect(tools.await_feedback.input.safeParse({ roundId, maxWaitSeconds: 45 }).success).toBe(
      true,
    );
  });

  it("sends progress notifications while it waits", { timeout: 15_000 }, async () => {
    const { roundId } = await start();
    const seen: { progress: number; total?: number | undefined }[] = [];
    const r = await h.client.callTool(
      { name: "await_feedback", arguments: { roundId, maxWaitSeconds: 6 } },
      { onprogress: (p) => seen.push(p) },
    );
    expect((r.structuredContent as { status: string }).status).toBe("pending");
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen[0]).toMatchObject({ total: 6 });
  });

  it("answers E_NOT_FOUND for an unknown round", async () => {
    const e = errorOf(await h.call("await_feedback", { roundId: "r-20261220-aaaaaa" }));
    expect(e.code).toBe("E_NOT_FOUND");
  });
});

describe("cancelling", () => {
  it("cancel_round cancels an open round once", async () => {
    const { roundId } = await start();
    const r = await h.call("cancel_round", { roundId });
    expect(tools.cancel_round.output.parse(r.structuredContent)).toEqual({ status: "cancelled" });
    expect(await awaitFeedback(roundId)).toMatchObject({ status: "cancelled" });
    expect(errorOf(await h.call("cancel_round", { roundId })).code).toBe("E_ROUND_STATE");
    const events = await readJsonl(
      join(h.root, "kostprobe/rounds", roundId, "feedback.jsonl"),
      "feedback",
    );
    expect(events.map((e) => e.type)).toEqual(["cancel"]);
  });

  it("a cancel event from the UI cancels the round", async () => {
    const { roundId, url } = await start();
    expect((await post(url, roundId, { type: "cancel" })).status).toBe(200);
    expect(await awaitFeedback(roundId)).toMatchObject({ status: "cancelled" });
    const got = tools.get_round.output.parse(
      (await h.call("get_round", { roundId })).structuredContent,
    );
    expect(got.round.status).toBe("cancelled");
  });
});

describe("get_round and list_rounds", () => {
  it("lists newest first, filters by status and limits", async () => {
    const one = await start();
    const two = await start({ ...ROUND, title: "Second" });
    await h.call("cancel_round", { roundId: one.roundId });

    const list = async (args: Record<string, unknown> = {}) =>
      tools.list_rounds.output.parse((await h.call("list_rounds", args)).structuredContent).rounds;
    expect((await list()).map((r) => r.id)).toEqual([two.roundId, one.roundId]);
    expect((await list({ status: "open" })).map((r) => r.title)).toEqual(["Second"]);
    expect(await list({ limit: 1 })).toHaveLength(1);

    const got = tools.get_round.output.parse(
      (await h.call("get_round", { roundId: two.roundId })).structuredContent,
    );
    expect(got.round.title).toBe("Second");
    expect(got.summary).toEqual({ votes: {}, reasons: [], answers: {} });
  });
});

describe("/api/rounds", () => {
  it("serves the inbox and the round view with prototype URLs", async () => {
    const { roundId, url } = await start();
    const pid = projectId(url);

    const inbox = (await (await api("/api/rounds?status=open")).json()) as {
      rounds: { projectId: string; id: string; project: string }[];
    };
    expect(inbox.rounds).toEqual([expect.objectContaining({ projectId: pid, id: roundId })]);
    expect((await (await api("/api/rounds?status=merged")).json()) as unknown).toEqual({
      rounds: [],
    });
    expect((await api("/api/rounds?status=nope")).status).toBe(400);

    const view = (await (await api(`/api/rounds/${pid}/${roundId}`)).json()) as {
      round: { id: string };
      summary: unknown;
      project: string;
      prototypes: Record<string, string>;
      viewport: unknown;
    };
    expect(view.round.id).toBe(roundId);
    expect(view.project).toBe(basename(h.root));
    expect(view.viewport).toEqual({ width: 390, height: 844 });
    const proto = `http://127.0.0.1:${h.daemon.lock.protoPort}/p/${pid}`;
    expect(view.prototypes).toEqual({
      current: expect.stringMatching(new RegExp(`^${proto}/current/[\\w-]{22}/home$`)),
      a: expect.stringMatching(new RegExp(`^${proto}/${roundId}:a/[\\w-]{22}/home$`)),
      b: expect.stringMatching(new RegExp(`^${proto}/${roundId}:b/[\\w-]{22}/intro$`)),
    });

    expect((await fetch(`http://127.0.0.1:${h.daemon.lock.port}/api/rounds`)).status).toBe(401);
    expect((await api(`/api/rounds/000000000000/${roundId}`)).status).toBe(404);
    expect((await api(`/api/rounds/${pid}/r-20261220-aaaaaa`)).status).toBe(404);
    expect((await api(`/api/rounds/${pid}/${roundId}/events`)).status).toBe(404);
  });

  it("validates events against the round", async () => {
    const { roundId, url } = await start();
    const codeOf = async (body: unknown) => {
      const res = await post(url, roundId, body);
      return [res.status, ((await res.json()) as { error: { code: string } }).error.code];
    };
    expect(await codeOf({ type: "pick", itemId: "c" })).toEqual([400, "E_SCHEMA"]);
    expect(await codeOf({ type: "pick", itemId: "a", at: "now" })).toEqual([400, "E_SCHEMA"]);
    expect(await codeOf({ type: "answer", questionId: "nope", text: "x" })).toEqual([
      400,
      "E_SCHEMA",
    ]);
    expect(await codeOf({ type: "vote", voteId: "v1", itemId: "a" })).toEqual([400, "E_SCHEMA"]);
    expect(
      await codeOf({
        type: "tweak",
        itemId: "a",
        path: "screens/home.html",
        offset: 0,
        from: "p-6",
        to: "p-8",
        kind: "class",
      }),
    ).toEqual([400, "E_SCHEMA"]);
    expect(await codeOf({ type: "submit", direction: "on_track" })).toEqual([409, "E_ROUND_STATE"]);
    expect((await post(url, roundId, { type: "pick", itemId: "current" })).status).toBe(200);
  });

  it("broadcasts round events over /events", async () => {
    const res = await api("/events");
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const { roundId } = await start();
    let text = "";
    while (!text.includes(roundId)) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain("event: round");
    expect(text).toContain('"status":"open"');
    await reader.cancel();
  });

  it("keeps the daemon alive while a round is open", async () => {
    const { roundId } = await start();
    const shutdown = async () =>
      ((await (await api("/shutdown", { method: "POST" })).json()) as { deferred: boolean })
        .deferred;
    expect(await shutdown()).toBe(true);
    await h.call("cancel_round", { roundId });
    expect(await shutdown()).toBe(false);
  });
});

describe("merge_round", () => {
  const versions = () => readJsonl(join(h.root, "kostprobe/twin/versions.jsonl"), "version");
  const merge = (args: Record<string, unknown>) => h.call("merge_round", args);
  async function decide(itemId: string) {
    const { roundId, url } = await start();
    await post(url, roundId, { type: "pick", itemId });
    await post(url, roundId, { type: "submit", direction: "on_track" });
    return roundId;
  }

  it("copies the winner into twin/ as a version with roundId", async () => {
    const open = await start();
    expect(errorOf(await merge({ roundId: open.roundId })).code).toBe("E_ROUND_STATE");
    await h.call("cancel_round", { roundId: open.roundId });

    const roundId = await decide("a");
    // A hand edit to another file becomes its own version first.
    await h.put("kostprobe/twin/assets/hand.css", "p{}");
    const r = await merge({ roundId });
    expect(tools.merge_round.output.parse(r.structuredContent)).toEqual({ version: 3 });
    const home = await readFile(join(h.root, "kostprobe/twin/screens/home.html"), "utf8");
    expect(home).toContain("text-2xl");
    expect((await versions()).map((l) => [l.v, l.note, l.roundId])).toEqual([
      [1, undefined, undefined],
      [2, "manual edit", undefined],
      [3, undefined, roundId],
    ]);
    expect(await awaitFeedback(roundId)).toMatchObject({ status: "merged" });
    expect(errorOf(await merge({ roundId })).code).toBe("E_ROUND_STATE");
  });

  it("answers E_BASE_CHANGED with the conflicting paths and writes nothing", async () => {
    const roundId = await decide("a");
    await h.call("twin_write", {
      files: [
        { path: "screens/home.html", html: "<h1>Changed</h1>" },
        { path: "screens/intro.html", html: "<p>New</p>" },
      ],
    });
    const a = errorOf(await merge({ roundId }));
    expect(a.code).toBe("E_BASE_CHANGED");
    expect(a.hint).toContain("screens/home.html");
    expect(a.hint).not.toContain("intro");
    expect(errorOf(await merge({ roundId, itemId: "b" })).hint).toContain("screens/intro.html");
    expect(errorOf(await merge({ roundId, itemId: "c" })).code).toBe("E_SCHEMA");
    expect((await versions()).map((l) => l.v)).toEqual([1, 2]);
    expect(await awaitFeedback(roundId)).toMatchObject({ status: "complete" });
  });

  it("merges a current winner without a new version", async () => {
    const roundId = await decide("current");
    expect((await merge({ roundId })).structuredContent).toEqual({ version: 1 });
    expect((await versions()).map((l) => l.v)).toEqual([1]);
    const got = tools.get_round.output.parse(
      (await h.call("get_round", { roundId })).structuredContent,
    );
    expect(got.round.status).toBe("merged");
  });
});
