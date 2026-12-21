import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type LocalCloudflare, startLocalCloudflare } from "../../../worker/test/local.ts";
import { readJsonl } from "../../src/daemon/files.ts";
import { tools } from "../../src/schema/tools.ts";
import { writeShareFile } from "../../src/share-target.ts";
import { linkNodeModules } from "../helpers/link.ts";
import { type Harness, harness } from "../helpers/mcp.ts";

// share_round and the vote poll against the real Worker bundle in Miniflare, behind a fake
// Cloudflare REST API (packages/worker/test/local.ts). No Cloudflare account is involved.
const FIXTURES = join(import.meta.dirname, "../../../../fixtures");
const SCRIPT = join(import.meta.dirname, "../../dist/worker/worker.js");
const OWNER_SECRET = "s".repeat(43);
const NO_KEYCHAIN = { get: async () => null, set: async () => {} };

const ROUND = {
  title: "Home header",
  brief: "Which header reads better?",
  items: [
    {
      id: "a",
      label: "Bold",
      bet: "A bigger title is clearer",
      entry: "home",
      files: [
        {
          path: "screens/home.html",
          html: '<h1 class="p-6 text-2xl">Home</h1><img src="assets/logo.svg" alt="">',
        },
        {
          path: "assets/logo.svg",
          base64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64"),
        },
      ],
    },
    {
      id: "b",
      label: "Calm",
      bet: "A smaller title is calmer",
      entry: "home",
      files: [{ path: "screens/home.html", html: '<h1 class="p-2 text-sm">Home</h1>' }],
    },
  ],
  recommended: "a",
};

type Reply = Awaited<ReturnType<Harness["call"]>>;
const ok = (r: Reply) => {
  expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
  return r.structuredContent as Record<string, unknown>;
};
const errorOf = (r: Reply) => {
  expect(r.isError).toBe(true);
  return r.structuredContent as { code: string; message: string; hint: string };
};
const until = async (cond: () => Promise<boolean>, ms = 5_000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out");
};

let cf: LocalCloudflare;
let h: Harness;
beforeAll(async () => {
  const script = await readFile(SCRIPT, "utf8").catch(() => {
    throw new Error(`${SCRIPT} is missing: run \`bun run build\` first.`);
  });
  cf = await startLocalCloudflare({
    dir: await mkdtemp(join(tmpdir(), "kp-cf-")),
    script,
    ownerSecret: OWNER_SECRET,
  });
  h = await harness({
    share: { apiBase: cf.apiBase, keychain: NO_KEYCHAIN, script: async () => script, pollMs: 100 },
  });
  await linkNodeModules(join(FIXTURES, "tw4-latest/node_modules"), h.root);
  await h.put("src/app.css", '@import "tailwindcss";\n');
  ok(
    await h.call("twin_write", {
      files: [{ path: "screens/home.html", html: '<h1 class="p-4">Home</h1>' }],
    }),
  );
}, 60_000);
afterAll(async () => {
  await h.close();
  await cf.close();
});

const startRound = async () =>
  tools.start_round.output.parse(ok(await h.call("start_round", ROUND)));
const share = async (roundId: string) =>
  tools.share_round.output.parse(ok(await h.call("share_round", { roundId })));
const connect = () =>
  writeShareFile(h.home, {
    schemaVersion: 1,
    adapter: "cloudflare",
    accountId: "0123456789abcdef0123456789abcdef",
    workerName: "kostprobe",
    workerUrl: cf.workerUrl,
    d1DatabaseId: "db",
    ownerSecret: OWNER_SECRET,
    apiToken: "local-token",
    connectedAt: new Date().toISOString(),
  });

describe("share_round", () => {
  it("is E_NO_SHARE_ADAPTER before `kostprobe connect`", async () => {
    const { roundId } = await startRound();
    const e = errorOf(await h.call("share_round", { roundId }));
    expect(e.code).toBe("E_NO_SHARE_ADAPTER");
    expect(e.hint).toContain("kostprobe connect cloudflare");
  });

  it("uploads a static snapshot, brings guest votes back, and keeps the link on re-share", async () => {
    await connect();
    const { roundId, url: reviewUrl } = await startRound();
    const before = Date.now();
    const { url, expiresAt } = await share(roundId);
    expect(url).toMatch(new RegExp(`^${cf.workerUrl}/s/[0-9a-f]{32}/$`));
    expect(Date.parse(expiresAt) - before).toBeGreaterThan(71.9 * 3_600_000);
    const token = url.split("/")[4] as string;

    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Home header");
    // Prototypes are static files with their Tailwind CSS compiled in, and assets beside them.
    const a = await fetch(`${cf.workerUrl}/p/${token}/a/home`);
    expect(a.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    const html = await a.text();
    expect(html).toMatch(/\.text-2xl\s*\{/);
    expect(html).toContain('src="/_kp/alpine.js"');
    expect((await fetch(`${cf.workerUrl}/p/${token}/a/assets/logo.svg`)).status).toBe(200);
    expect(await (await fetch(`${cf.workerUrl}/p/${token}/current/home`)).text()).toMatch(
      /\.p-4\s*\{/,
    );
    expect((await fetch(`${cf.workerUrl}/_kp/alpine.js`)).status).toBe(200);
    const round = ok(await h.call("get_round", { roundId })).round as { share?: unknown };
    expect(round.share).toEqual({ url, expiresAt });

    // A re-share keeps the link. Tailwind v4's compiler only ever adds classes, so the first
    // re-share may change some CSS; after that, unchanged files are never uploaded again.
    expect((await share(roundId)).url).toBe(url);
    const uploaded = cf.uploaded.length;
    expect(new Set(cf.uploaded).size).toBe(uploaded);
    expect((await share(roundId)).url).toBe(url);
    expect(cf.uploaded.length).toBe(uploaded);

    const vote = await fetch(`${url}vote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada", itemId: "b", comment: "Calmer" }),
    });
    expect(vote.status).toBe(201);
    const feedback = join(h.root, "kostprobe/rounds", roundId, "feedback.jsonl");
    const votes = async () =>
      (await readJsonl(feedback, "feedback")).filter((e) => e.type === "vote");
    await until(async () => (await votes()).length === 1);
    // Later polls see the same vote again and add nothing.
    await new Promise((r) => setTimeout(r, 400));
    expect(await votes()).toEqual([
      expect.objectContaining({
        reviewer: { kind: "guest", name: "Ada", via: "share" },
        itemId: "b",
        comment: "Calmer",
      }),
    ]);

    const pid = (/\/r\/([0-9a-f]{12})\//.exec(reviewUrl) as RegExpExecArray)[1];
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${h.daemon.lock.port}/api/rounds/${pid}/${roundId}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${h.daemon.lock.token}` },
      });
    const view = (await (await api("")).json()) as { guestVotes: unknown };
    expect(view.guestVotes).toEqual([{ name: "Ada", itemId: "b", comment: "Calmer" }]);
    for (const e of [
      { type: "pick", itemId: "a" },
      { type: "submit", direction: "on_track" },
    ])
      expect((await api("/events", { method: "POST", body: JSON.stringify(e) })).status).toBe(200);
    const fb = tools.await_feedback.output.parse(
      ok(await h.call("await_feedback", { roundId, maxWaitSeconds: 1 })),
    );
    expect(fb.status).toBe("complete");
    expect(fb.result?.guestVotes).toEqual([{ name: "Ada", itemId: "b", comment: "Calmer" }]);
  }, 60_000);

  it("re-includes every live share in an upload and drops expired ones", async () => {
    await connect();
    const first = await share((await startRound()).roundId);
    const expired = "e".repeat(32);
    const dir = join(h.home, "shares", expired);
    await mkdir(join(dir, "files/a/screens"), { recursive: true });
    await writeFile(join(dir, "files/a/screens/home.html"), "<p>old</p>");
    await writeFile(
      join(dir, "meta.json"),
      JSON.stringify({
        schemaVersion: 1,
        token: expired,
        roundId: "r-20261201-aaaaaa",
        projectRoot: h.root,
        expiresAt: "2026-12-01T00:00:00.000Z",
        page: {
          ...JSON.parse(
            await readFile(
              join(h.home, "shares", first.url.split("/")[4] as string, "meta.json"),
              "utf8",
            ),
          ).page,
        },
      }),
    );
    const second = await share((await startRound()).roundId);
    expect(second.url).not.toBe(first.url);
    expect(await readdir(join(h.home, "shares"))).not.toContain(expired);
    // The first share's files are still served after the second upload replaced the asset set.
    const token = first.url.split("/")[4] as string;
    expect((await fetch(`${cf.workerUrl}/p/${token}/a/home`)).status).toBe(200);
    expect((await fetch(first.url)).status).toBe(200);
  }, 60_000);

  it("shares only open rounds", async () => {
    await connect();
    const { roundId } = await startRound();
    ok(await h.call("cancel_round", { roundId }));
    expect(errorOf(await h.call("share_round", { roundId })).code).toBe("E_ROUND_STATE");
  });
});
