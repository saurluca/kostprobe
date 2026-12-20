import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, test } from "@playwright/test";
import { linkNodeModules } from "../packages/kostprobe/test/helpers/link.ts";

// Phase 2 E2E (plan.md "Phase 2 E2E"), against the built CLI. Needs `bun run build`.
const CLI = join(import.meta.dirname, "../packages/kostprobe/dist/cli.js");
const FIXTURE = join(import.meta.dirname, "../fixtures/tw4-latest");
const run = promisify(execFile);

let home: string;
let project: string;
let client: Client;

test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "kp-e2e-home-"));
  project = await mkdtemp(join(tmpdir(), "kp-e2e-"));
  await linkNodeModules(join(FIXTURE, "node_modules"), project);
  await mkdir(join(project, "src"));
  await writeFile(join(project, "src/app.css"), await readFile(join(FIXTURE, "src/app.css")));
  const env = { ...(process.env as Record<string, string>), KOSTPROBE_HOME: home };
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
});

const V1 = '<main class="p-6"><h1>Home</h1></main>';
const CALM = '<main class="p-6"><h1 class="text-3xl">Home</h1></main>';

const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  return r.structuredContent as Record<string, unknown>;
};

test("a 'too busy' note becomes an accepted rule; merge, round 2 on v2, rollback", async ({
  page,
}) => {
  await call("twin_write", {
    files: [{ path: "screens/home.html", html: V1 }],
  });
  const { roundId, url } = (await call("start_round", {
    title: "Home hero",
    brief: "How much should the home screen show?",
    items: [
      {
        id: "a",
        label: "Packed",
        bet: "More on screen is more useful",
        entry: "home",
        files: [
          {
            path: "screens/home.html",
            html: '<main class="p-6"><h1 class="bg-brand text-white">Home</h1><p>News</p><p>Deals</p><p>Tips</p></main>',
          },
        ],
      },
      {
        id: "b",
        label: "Calm",
        bet: "One message reads faster",
        entry: "home",
        files: [{ path: "screens/home.html", html: CALM }],
      },
    ],
    recommended: "a",
  })) as { roundId: string; url: string };

  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(url);
  const packed = page.locator("section[aria-labelledby=col-a]");
  await packed.getByRole("button", { name: "Too busy" }).click();
  await packed.getByRole("textbox").fill("too busy");
  await page
    .locator("section[aria-labelledby=col-b]")
    .getByRole("button", { name: /Pick/ })
    .click();
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("Waiting for your agent to propose rules")).toBeVisible();

  const fb = (await call("await_feedback", { roundId, maxWaitSeconds: 10 })) as {
    result: { winner: string; reasons: { itemId: string; note?: string }[] };
  };
  expect(fb.result.winner).toBe("b");
  expect(fb.result.reasons).toEqual([expect.objectContaining({ itemId: "a", note: "too busy" })]);

  const proposed = await call("propose_rules", {
    roundId,
    rules: [
      {
        text: "Show one main message per screen",
        why: "The packed home was too busy.",
        scope: "global",
        category: "visual",
        evidenceItemId: "a",
        quote: "too busy",
      },
    ],
  });
  expect(proposed).toEqual({ proposed: ["t1"], updated: [] });

  // The rule arrives over SSE, without a reload.
  const card = page.getByRole("listitem").filter({ hasText: "Show one main message per screen" });
  await expect(card.getByText("Proposed")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("round-rules.png"), fullPage: true });
  await card.getByRole("button", { name: "Accept" }).focus();
  await page.keyboard.press("Enter");
  await expect(card.getByText("Accepted · strength 0.6")).toBeVisible();

  const taste = (await call("get_taste", {})) as {
    markdown: string;
    rules: { id: string; status: string; strength: number }[];
  };
  expect(taste.rules).toEqual([
    expect.objectContaining({ id: "t1", status: "accepted", strength: 0.6 }),
  ]);
  expect(taste.markdown).toContain(
    `- Show one main message per screen (t1, global, strength 0.6, ${roundId})`,
  );
  expect(await readFile(join(project, "kostprobe/taste/taste.md"), "utf8")).toBe(taste.markdown);

  await page.goto(`${new URL(url).origin}/taste`);
  await expect(page.getByRole("heading", { name: "Visual (1)" })).toBeVisible();
  await expect(page.getByText("Show one main message per screen")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("taste.png"), fullPage: true });
  expect(problems).toEqual([]);

  // 4. merge_round makes v2 from the winner.
  expect(await call("merge_round", { roundId })).toEqual({ version: 2 });
  const home = async (version?: number) =>
    (await call("twin_read", { paths: ["screens/home.html"], ...(version && { version }) })) as {
      version: number;
      files: { html: string }[];
    };
  expect(await home()).toMatchObject({ version: 2, files: [{ html: CALM }] });

  // 5. Round 2 is based on v2; after a rollback, the twin reads as v1 again.
  const r2 = (await call("start_round", {
    title: "Home title size",
    brief: "Smaller title?",
    items: [
      {
        id: "a",
        label: "Small",
        bet: "Quieter",
        entry: "home",
        files: [{ path: "screens/home.html", html: V1 }],
      },
    ],
    recommended: "a",
  })) as { roundId: string };
  const got = (await call("get_round", { roundId: r2.roundId })) as {
    round: { baseVersion: number };
  };
  expect(got.round.baseVersion).toBe(2);
  await call("cancel_round", { roundId: r2.roundId });
  const v1 = await home(1);
  expect(v1.files).toMatchObject([{ html: V1 }]);
  expect(
    await call("twin_write", {
      files: (await call("twin_read", { version: 1 })).files,
      replace: true,
      note: "rollback to v1",
    }),
  ).toMatchObject({ version: 3 });
  expect(await home()).toMatchObject({ version: 3, files: [{ html: V1 }] });
});
