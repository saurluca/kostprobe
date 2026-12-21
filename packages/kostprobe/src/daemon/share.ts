import { randomBytes } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { shippedWorker } from "../connect.ts";
import { KpError } from "../errors.ts";
import { isoTime, pickTarget, SCHEMA_VERSION } from "../schema/common.ts";
import type { LocalShare, Round, SharePage } from "../schema/files.ts";
import { type Keychain, readShareFile, readShareTarget } from "../share-target.ts";
import { type AssetFile, deployAssets } from "./cloudflare.ts";
import { readJson, writeAtomic } from "./files.ts";
import { ALPINE_PATH, alpineFile } from "./proto.ts";
import { renderScreen } from "./render.ts";
import { branchDir, type GuestVote, loadRound } from "./rounds.ts";
import { type In, layered, type Out, readLayered, twinDir } from "./twin.ts";

const POLL_MS = 30_000; // spec §7
const DEFAULT_TTL_HOURS = 72;
const TOKEN = /^[0-9a-f]{32}$/;
const SCREEN_FILE = /^screens\/([a-z0-9-]+)\.html$/;

const Votes = z.object({
  votes: z.array(
    z.object({
      voteId: z.string().min(1).max(64),
      itemId: pickTarget,
      name: z.string().min(1).max(40),
      comment: z.string().max(500).optional(),
      at: isoTime,
    }),
  ),
});

const sharesDir = (home: string): string => join(home, "shares");

export interface ShareOptions {
  home: string;
  /** The project's Tailwind CSS for some HTML (the daemon's cached compiler). */
  css: (projectRoot: string, html: readonly string[]) => Promise<string>;
  addVotes: (root: string, roundId: string, votes: readonly GuestVote[]) => Promise<number>;
  setShare: (root: string, roundId: string, share: NonNullable<Round["share"]>) => Promise<void>;
  /** Where the Cloudflare API token lives; default the OS keychain. */
  keychain?: Keychain;
  /** The Worker bundle to deploy; default the one shipped next to the CLI. */
  script?: () => Promise<string>;
  /** Cloudflare API base, for a local fake in tests (`KOSTPROBE_CLOUDFLARE_API`). */
  apiBase?: string | undefined;
  fetch?: typeof fetch;
  /** Vote poll interval; spec §7 says 30 s, tests go faster. */
  pollMs?: number;
}

/** Every file under `dir`, as POSIX paths relative to it (dotfiles and symlinks skipped). */
async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((d) => d.isFile() && !d.name.startsWith("."))
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join("/"))
    .sort();
}

/**
 * Share links (spec §7): `share_round` snapshots a round into static files under
 * `~/.kostprobe/shares/<token>/`, uploads every live share, and registers the share with the
 * Worker; `poll` brings guest votes of open shared rounds into their feedback.
 */
export function createShares(opts: ShareOptions) {
  const fetchFn = opts.fetch ?? fetch;
  const script = opts.script ?? shippedWorker;
  // Each upload replaces the whole asset set, so uploads never overlap.
  let uploads: Promise<unknown> = Promise.resolve();

  /** Every share on disk, expired or not. A broken one is skipped. */
  async function listShares(): Promise<LocalShare[]> {
    const out: LocalShare[] = [];
    for (const token of await readdir(sharesDir(opts.home)).catch(() => [])) {
      if (!TOKEN.test(token)) continue;
      const meta = await readJson(
        join(sharesDir(opts.home), token, "meta.json"),
        "localShare",
      ).catch(() => undefined);
      if (meta?.token === token) out.push(meta);
    }
    return out;
  }

  /** The static files of every live share, plus Alpine; expired shares are deleted. */
  async function liveAssets(now: number): Promise<AssetFile[]> {
    const files: AssetFile[] = [{ path: ALPINE_PATH, data: await readFile(alpineFile) }];
    for (const s of await listShares()) {
      const dir = join(sharesDir(opts.home), s.token);
      if (Date.parse(s.expiresAt) <= now) {
        await rm(dir, { recursive: true, force: true });
        continue;
      }
      for (const rel of await listFiles(join(dir, "files")))
        files.push({ path: `/${s.token}/${rel}`, data: await readFile(join(dir, "files", rel)) });
    }
    return files;
  }

  /** Render every screen and copy every asset of each context into `files/<context>/`. */
  async function snapshot(root: string, round: Round, dir: string): Promise<void> {
    await rm(join(dir, "files"), { recursive: true, force: true });
    const contexts: [string, string[]][] = [
      ["current", [twinDir(root)]],
      ...round.items.map((i): [string, string[]] => [
        i.id,
        [branchDir(root, round.id, i.id), twinDir(root)],
      ]),
    ];
    for (const [context, roots] of contexts) {
      const rels = new Set((await Promise.all(roots.map(listFiles))).flat());
      for (const rel of rels) {
        const out = join(dir, "files", context, ...rel.split("/"));
        if (rel.startsWith("assets/")) {
          const data = await readLayered(roots, rel);
          if (data) await writeAtomic(out, data);
          continue;
        }
        const screen = SCREEN_FILE.exec(rel)?.[1];
        if (!screen) continue; // Blocks are expanded into the screens.
        const entry = round.items.find((i) => i.id === context)?.entry;
        try {
          const { html } = await renderScreen(layered(...roots), screen, {
            css: (h) => opts.css(root, h),
            alpineSrc: ALPINE_PATH,
          });
          await writeAtomic(out, html);
        } catch (e) {
          // A broken screen elsewhere in the twin shouldn't block the share; an option's entry must render.
          if (!(e instanceof KpError) || screen === entry) throw e;
        }
      }
    }
  }

  async function registerShare(
    target: { workerUrl: string; ownerSecret: string },
    s: LocalShare,
  ): Promise<void> {
    let res: Response | undefined;
    try {
      res = await fetchFn(`${target.workerUrl}/api/shares/${s.token}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${target.ownerSecret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ roundId: s.roundId, expiresAt: s.expiresAt, page: s.page }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      // Answered below.
    }
    if (!res?.ok)
      throw new KpError(
        "E_SHARE",
        `The share Worker did not accept the share (${res ? `HTTP ${res.status}` : "no answer"}).`,
        res?.status === 401
          ? "The Worker's owner secret differs from share.json; run `kostprobe connect cloudflare` again."
          : "A new Worker can take a minute to come up on workers.dev; call share_round again.",
      );
  }

  async function shareRound(root: string, input: In<"share_round">): Promise<Out<"share_round">> {
    const round = await loadRound(root, input.roundId);
    if (round.status !== "open")
      throw new KpError(
        "E_ROUND_STATE",
        `Round ${round.id} is ${round.status}, so it can't be shared.`,
        "Share an open round; call list_rounds to see them.",
      );
    const target = await readShareTarget(opts.home, opts.keychain);
    const config = await readJson(join(root, "kostprobe", "config.json"), "config");
    const ttl = input.ttlHours ?? config.share?.defaultTtlHours ?? DEFAULT_TTL_HOURS;
    const now = Date.now();
    const expiresAt = new Date(now + ttl * 3_600_000).toISOString();
    // Sharing again keeps the link while it's live.
    const old = /\/s\/([0-9a-f]{32})\/$/.exec(round.share?.url ?? "")?.[1];
    const live = old && round.share && Date.parse(round.share.expiresAt) > now;
    const token = live ? old : randomBytes(16).toString("hex");

    const recommended = round.items.find((i) => i.id === round.recommended);
    const page: SharePage = {
      title: round.title,
      brief: round.brief,
      viewport: { width: config.viewport.width, height: config.viewport.height },
      columns: [
        {
          id: "current",
          label: "Current",
          bet: "What you have now.",
          entry: recommended?.entry ?? round.items[0]?.entry ?? "",
        },
        ...round.items.map((i) => ({
          id: i.id,
          label: i.label,
          bet: i.bet,
          entry: i.entry,
          ...(i.id === round.recommended && { recommended: true }),
        })),
      ],
    };
    const share: LocalShare = {
      schemaVersion: SCHEMA_VERSION,
      token,
      roundId: round.id,
      projectRoot: root,
      expiresAt,
      page,
    };
    const dir = join(sharesDir(opts.home), token);
    await snapshot(root, round, dir);
    await writeAtomic(join(dir, "meta.json"), `${JSON.stringify(share, null, 2)}\n`, 0o600);

    const run = uploads.then(async () =>
      deployAssets(target, await liveAssets(Date.now()), await script(), {
        fetch: fetchFn,
        ...(opts.apiBase && { apiBase: opts.apiBase }),
      }),
    );
    uploads = run.catch(() => {});
    await run;
    await registerShare(target, share);
    const url = `${target.workerUrl}/s/${token}/`;
    await opts.setShare(root, round.id, { url, expiresAt });
    return { url, expiresAt };
  }

  let polling = false;
  /** Fetch the votes of every open shared round and append the new ones (deduped by voteId). */
  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      // Polling needs only the owner secret, so no keychain prompt every 30 s.
      const conn = await readShareFile(opts.home).catch(() => null);
      if (!conn) return;
      const rounds = new Map<string, LocalShare>();
      for (const s of await listShares()) rounds.set(`${s.projectRoot}\0${s.roundId}`, s);
      for (const s of rounds.values()) {
        try {
          const r = await loadRound(s.projectRoot, s.roundId);
          if (r.status !== "open") continue;
          const res = await fetchFn(
            `${conn.workerUrl}/api/votes?round=${encodeURIComponent(r.id)}`,
            {
              headers: { authorization: `Bearer ${conn.ownerSecret}` },
              signal: AbortSignal.timeout(15_000),
            },
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const { votes } = Votes.parse(await res.json());
          await opts.addVotes(s.projectRoot, r.id, votes);
        } catch (e) {
          // Logged and retried on the next poll; a vote is never lost on the Worker.
          console.error(`kostprobe: polling votes of ${s.roundId} failed:`, e);
        }
      }
    } finally {
      polling = false;
    }
  }

  return {
    tools: { share_round: shareRound },
    poll,
    /** Poll every 30 s until the returned function is called. */
    start(): () => void {
      const timer = setInterval(() => void poll(), opts.pollMs ?? POLL_MS);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}
