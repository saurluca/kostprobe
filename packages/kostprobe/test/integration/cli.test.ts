import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tools } from "../../src/schema/tools.ts";
import { probe, readLockfile } from "../../src/shim/daemon-client.ts";
import { linkNodeModules } from "../helpers/link.ts";

// Real processes of the built CLI (engineering.md §4, integration).
const CLI = join(import.meta.dirname, "../../dist/cli.js");
const run = promisify(execFile);
let home: string;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const cli = (...args: string[]) =>
  run(process.execPath, [CLI, ...args], { env: { ...process.env, KOSTPROBE_HOME: home } });

beforeAll(() => {
  if (!existsSync(CLI)) throw new Error("Run `bun run build` before the integration tests.");
});
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "kp-cli-"));
});
afterEach(async () => {
  const lock = await readLockfile(home);
  if (lock && alive(lock.pid)) process.kill(lock.pid, "SIGKILL");
});

describe("kostprobe open --print", () => {
  it("two racing shims leave one daemon", async () => {
    const [a, b] = await Promise.all([cli("open", "--print"), cli("open", "--print")]);
    expect(a.stdout).toBe(b.stdout);
    const lock = await readLockfile(home);
    expect(lock && a.stdout).toBe(`http://127.0.0.1:${lock?.port}/#t=${lock?.token}\n`);
    expect(lock && (await probe(lock))).toMatchObject({ ok: true, pid: lock?.pid });
  });

  it("takes over after the daemon is killed with SIGKILL", async () => {
    await cli("open", "--print");
    const first = await readLockfile(home);
    if (!first) throw new Error("no lockfile");
    process.kill(first.pid, "SIGKILL");
    while (alive(first.pid)) await sleep(20);

    await cli("open", "--print");
    const second = await readLockfile(home);
    expect(second?.pid).not.toBe(first.pid);
    expect(second && (await probe(second))).toBeTruthy();
  });
});

describe("kostprobe daemon", () => {
  it.skipIf(process.platform === "win32")("removes its lockfile on SIGTERM", async () => {
    const child = spawn(process.execPath, [CLI, "daemon"], {
      env: { ...process.env, KOSTPROBE_HOME: home },
      stdio: "ignore",
    });
    let lock = await readLockfile(home);
    while (!lock) {
      await sleep(20);
      lock = await readLockfile(home);
    }
    const exited = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(await readLockfile(home)).toBeUndefined();
  });
});

describe("kostprobe mcp", () => {
  it("serves the tools over stdio and starts the daemon on the first call", async () => {
    const project = await mkdtemp(join(tmpdir(), "kp-mcp-"));
    await mkdir(join(project, "kostprobe"));
    await writeFile(
      join(project, "kostprobe/config.json"),
      JSON.stringify({
        schemaVersion: 1,
        css: { css: "app.css" },
        tailwind: "auto",
        viewport: { width: 390, height: 844 },
        bootstrap: "grow",
      }),
    );
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI, "mcp"],
        cwd: project,
        env: { ...(process.env as Record<string, string>), KOSTPROBE_HOME: home },
        stderr: "ignore",
      }),
    );
    try {
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(
        Object.keys(tools).sort(),
      );
      const r = await client.callTool({
        name: "twin_write",
        arguments: { files: [{ path: "screens/a.html", html: "<p>a</p>" }] },
      });
      expect(r.structuredContent).toEqual({ version: 1, warnings: [] });
    } finally {
      await client.close();
    }
  });
});

describe("kostprobe init", () => {
  it("writes the skill shipped in dist/", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kp-cli-init-"));
    const fixture = join(import.meta.dirname, "../../../../fixtures/tw4-latest");
    await linkNodeModules(join(fixture, "node_modules"), dir);
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src/app.css"), '@import "tailwindcss";\n');
    const { stdout } = await run(process.execPath, [CLI, "init", "--yes"], {
      cwd: dir,
      env: { ...process.env, KOSTPROBE_HOME: home, CLAUDE_CONFIG_DIR: dir },
    });
    expect(stdout).toContain("✓ wrote kostprobe/config.json");
    const shipped = await readFile(
      join(import.meta.dirname, "../../dist/skills/kostprobe/SKILL.md"),
      "utf8",
    );
    expect(await readFile(join(dir, ".agents/skills/kostprobe/SKILL.md"), "utf8")).toBe(shipped);
    expect(shipped).toMatch(/^---\nname: kostprobe\n/);
  });
});
