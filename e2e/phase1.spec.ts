import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, test } from "@playwright/test";
import { linkNodeModules } from "../packages/kostprobe/test/helpers/link.ts";

// The whole Phase 1 loop against the built CLI (plan.md "Phase 1 E2E"). Needs `bun run build`.
const CLI = join(import.meta.dirname, "../packages/kostprobe/dist/cli.js");
const FIXTURE = join(import.meta.dirname, "../fixtures/tw4-latest");
const run = promisify(execFile);

let home: string;
let client: Client;

test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "kp-e2e-home-"));
  const project = await mkdtemp(join(tmpdir(), "kp-e2e-"));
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

const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  return r.structuredContent as Record<string, unknown>;
};

const screen = (heading: string, cls: string) =>
  `<main class="p-6"><h1 class="${cls}">${heading}</h1><a href="kp:screen/about">About</a></main>`;

test("agent writes, starts a round, owner picks b, agent gets the result", async ({ page }) => {
  await call("twin_write", {
    files: [
      { path: "screens/home.html", html: screen("Home", "text-2xl") },
      { path: "screens/about.html", html: '<main class="p-6"><p>About</p></main>' },
    ],
  });
  const { roundId, url } = (await call("start_round", {
    title: "Home header",
    brief: "Which header reads better?",
    items: [
      {
        id: "a",
        label: "Plain",
        bet: "Quiet header",
        entry: "home",
        files: [{ path: "screens/home.html", html: screen("Home A", "text-2xl") }],
      },
      {
        id: "b",
        label: "Brand",
        bet: "Brand colour block",
        entry: "home",
        files: [
          {
            path: "screens/home.html",
            html: screen("Home B", "bg-brand text-white rounded-card p-4"),
          },
        ],
      },
    ],
    recommended: "a",
  })) as { roundId: string; url: string };

  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(url);
  await expect(page.getByText("Which header reads better?")).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(3);
  const b = page.frameLocator('iframe[title="Prototype: Brand"]').locator("h1");
  await expect(b).toHaveText("Home B");
  // Styled by the fixture's own @theme (--color-brand: #1e3a8a).
  await expect(b).toHaveCSS("background-color", "rgb(30, 58, 138)");

  const col = page.locator("section[aria-labelledby=col-b]");
  await col.getByRole("button", { name: /Pick/ }).click();
  await col.getByRole("button", { name: "Love it" }).click();
  await col.getByRole("textbox").fill("Brand block pops");
  await page.screenshot({ path: test.info().outputPath("round.png"), fullPage: true });
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("Sent to your agent")).toBeVisible();

  const fb = (await call("await_feedback", { roundId, maxWaitSeconds: 10 })) as {
    status: string;
    result: { winner: string; direction: string; reasons: unknown[] };
  };
  expect(fb.status).toBe("complete");
  expect(fb.result.winner).toBe("b");
  expect(fb.result.direction).toBe("refine");
  expect(fb.result.reasons).toEqual([
    expect.objectContaining({ itemId: "b", chips: ["love-it"], note: "Brand block pops" }),
  ]);
  expect(problems).toEqual([]);
});
