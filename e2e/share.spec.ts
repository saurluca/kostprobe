import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { devices, expect, test } from "@playwright/test";
import { writeShareFile } from "../packages/kostprobe/src/share-target.ts";
import { linkNodeModules } from "../packages/kostprobe/test/helpers/link.ts";
import { type LocalCloudflare, startLocalCloudflare } from "../packages/worker/test/local.ts";

// Share E2E (plan.md P4-3): share_round → a guest votes on the share page → the vote shows in the
// owner's review UI. The built Worker runs in Miniflare behind a fake Cloudflare API; no account.
// Needs `bun run build`.
const DIST = join(import.meta.dirname, "../packages/kostprobe/dist");
const CLI = join(DIST, "cli.js");
const FIXTURE = join(import.meta.dirname, "../fixtures/tw4-latest");
const OWNER_SECRET = "e2e-owner-secret-0123456789abcdefghijk";
const run = promisify(execFile);

let home: string;
let client: Client;
let cf: LocalCloudflare;

test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "kp-e2e-home-"));
  const project = await mkdtemp(join(tmpdir(), "kp-e2e-"));
  cf = await startLocalCloudflare({
    dir: await mkdtemp(join(tmpdir(), "kp-e2e-cf-")),
    script: await readFile(join(DIST, "worker/worker.js"), "utf8"),
    ownerSecret: OWNER_SECRET,
  });
  // What `kostprobe connect cloudflare` leaves behind, with the token in the file (no keychain).
  await writeShareFile(home, {
    schemaVersion: 1,
    adapter: "cloudflare",
    accountId: "0123456789abcdef0123456789abcdef",
    workerName: "kostprobe",
    workerUrl: cf.workerUrl,
    d1DatabaseId: "local",
    ownerSecret: OWNER_SECRET,
    apiToken: "local-token",
    connectedAt: new Date().toISOString(),
  });
  await linkNodeModules(join(FIXTURE, "node_modules"), project);
  await mkdir(join(project, "src"));
  await writeFile(join(project, "src/app.css"), await readFile(join(FIXTURE, "src/app.css")));
  const env = {
    ...(process.env as Record<string, string>),
    KOSTPROBE_HOME: home,
    KOSTPROBE_CLOUDFLARE_API: cf.apiBase,
  };
  await run(process.execPath, [CLI, "init", "--yes"], {
    cwd: project,
    env: { ...env, CLAUDE_CONFIG_DIR: project },
  });
  client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp"],
      cwd: project,
      env,
      stderr: "ignore",
    }),
  );
});

test.afterAll(async () => {
  await client.close();
  const lock = JSON.parse(await readFile(join(home, "daemon.json"), "utf8").catch(() => "{}"));
  if (lock.pid) process.kill(lock.pid, "SIGTERM");
  await cf.close();
});

const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  return r.structuredContent as Record<string, unknown>;
};

test("share → a guest votes from their phone → the vote shows in the owner's UI", async ({
  page,
  browser,
}) => {
  // The daemon polls the Worker every 30 s (spec §7).
  test.setTimeout(120_000);
  await call("twin_write", {
    files: [{ path: "screens/home.html", html: '<main class="p-6"><h1>Home</h1></main>' }],
  });
  const { roundId, url: reviewUrl } = (await call("start_round", {
    title: "Home title",
    brief: "Which title reads better?",
    items: [
      {
        id: "a",
        label: "Big",
        bet: "A big title is clearer",
        entry: "home",
        files: [
          {
            path: "screens/home.html",
            html: '<main class="p-6"><h1 class="text-4xl">Home</h1></main>',
          },
        ],
      },
      {
        id: "b",
        label: "Calm",
        bet: "A small title is calmer",
        entry: "home",
        files: [
          {
            path: "screens/home.html",
            html: '<main class="p-6"><h1 class="text-sm">Home</h1></main>',
          },
        ],
      },
    ],
    recommended: "a",
  })) as { roundId: string; url: string };
  const { url } = (await call("share_round", { roundId })) as { url: string };
  expect(url.startsWith(`${cf.workerUrl}/s/`)).toBe(true);

  // The guest: another browser, a phone, no kostprobe.
  const guest = await browser.newContext({ ...devices["Pixel 7"] });
  const g = await guest.newPage();
  const problems: string[] = [];
  g.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  g.on("pageerror", (e) => problems.push(e.message));
  await g.goto(url);
  await expect(g.getByRole("heading", { name: "Home title" })).toBeVisible();
  // The prototype renders in its sandboxed frame, with the compiled Tailwind CSS.
  const calm = g.frameLocator('iframe[title="Prototype: Calm"]');
  await expect(calm.getByRole("heading", { name: "Home" })).toHaveCSS("font-size", "14px");
  await g.getByRole("button", { name: "Vote for Calm" }).click();
  await g.getByLabel("Your name").fill("Ada");
  await g.getByLabel("Why? (optional)").fill("Calmer to read");
  await g.getByRole("button", { name: "Send vote" }).click();
  await expect(g.getByText("Thanks, Ada.")).toBeVisible();
  await g.screenshot({ path: test.info().outputPath("share-page.png"), fullPage: true });
  expect(problems).toEqual([]);
  await guest.close();

  // The owner sees it without a reload, at most one poll later.
  await page.goto(reviewUrl);
  await expect(page.getByRole("link", { name: url })).toBeVisible();
  const votes = page.getByRole("list", { name: "Guest votes for Calm" });
  await expect(votes).toHaveText("Ada: Calmer to read", { timeout: 45_000 });
  await expect(page.getByText("1 guest vote")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("owner-guest-vote.png"), fullPage: true });
});
