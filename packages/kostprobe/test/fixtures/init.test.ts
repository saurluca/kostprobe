import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mcpCommand } from "../../src/init.ts";
import { type Io, run } from "../../src/main.ts";
import { Config } from "../../src/schema/files.ts";
import { linkNodeModules } from "../helpers/link.ts";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");
const SKILL = join(import.meta.dirname, "../../../../skills/kostprobe/SKILL.md");

/** A fixture copied to a temp dir, with its node_modules symlinked. */
async function copyFixture(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `kp-init-${name}-`));
  await cp(join(FIXTURES, name), dir, {
    recursive: true,
    filter: (src) => !src.endsWith("node_modules"),
  });
  await linkNodeModules(join(FIXTURES, name, "node_modules"), dir);
  return dir;
}

async function init(cwd: string, args: string[], extra: Partial<Io> = {}) {
  let out = "";
  const code = await run(["init", ...args], {
    // An empty Claude config dir, so the user's own plugins don't count.
    env: { CLAUDE_CONFIG_DIR: join(cwd, ".no-claude") },
    cliPath: "",
    cwd,
    out: (s) => {
      out += s;
    },
    err: () => {},
    ...extra,
  });
  return { code, out };
}

const read = (dir: string, p: string) => readFile(join(dir, p), "utf8");

describe.each([
  ["tw4.0", { css: "src/app.css" }],
  ["tw4-latest", { css: "src/app.css" }],
  ["plain-web", { css: "src/site.css" }],
  ["tw3", { css: "src/app.css", config: "tailwind.config.js" }],
  ["nativewind4", { css: "app/global.css", config: "tailwind.config.js" }],
])("init --yes on %s", (fixture, css) => {
  it("writes config, layout, skills, AGENTS.md and is idempotent", async () => {
    const dir = await copyFixture(fixture);
    const first = await init(dir, ["--yes"]);
    expect(first.code).toBe(0);
    expect(first.out).toContain("npx -y kostprobe mcp");
    expect(first.out).toContain("[mcp_servers.kostprobe]");

    const config = Config.parse(JSON.parse(await read(dir, "kostprobe/config.json")));
    expect(config).toMatchObject({ css, tailwind: "auto", bootstrap: "grow" });
    if (fixture === "tw3")
      expect(config.fonts).toEqual([
        { family: "Brand Sans", src: "src/fonts/brand-sans.woff2", weight: 400 },
      ]);
    expect(config.$schema).toMatch(/schemas\/config\.schema\.json$/);
    expect(await readdir(join(dir, "kostprobe/twin"))).toEqual(["assets", "blocks", "screens"]);
    expect(await readdir(join(dir, "kostprobe"))).toEqual([
      "config.json",
      "rounds",
      "taste",
      "twin",
    ]);
    const skill = await readFile(SKILL, "utf8");
    expect(await read(dir, ".agents/skills/kostprobe/SKILL.md")).toBe(skill);
    expect(await read(dir, ".claude/skills/kostprobe/SKILL.md")).toBe(skill);
    const agents = await read(dir, "AGENTS.md");
    expect(agents).toContain("kostprobe/taste/taste.md");

    const again = await init(dir, ["--yes"]);
    expect(again.out).toContain("config.json exists");
    expect(again.out).toContain("AGENTS.md section is up to date");
    expect(await read(dir, "AGENTS.md")).toBe(agents);
  });
});

describe("init", () => {
  it("--lean adds .gitignore lines once", async () => {
    const dir = await copyFixture("tw4-latest");
    await writeFile(join(dir, ".gitignore"), "node_modules/");
    await init(dir, ["--lean", "--yes"]);
    await init(dir, ["--lean", "--yes"]);
    expect(await read(dir, ".gitignore")).toBe(
      "node_modules/\nkostprobe/twin/.objects/\nkostprobe/rounds/*/branches/\n",
    );
  });

  it("asks before changing AGENTS.md and keeps it on no", async () => {
    const dir = await copyFixture("tw4-latest");
    await writeFile(join(dir, "AGENTS.md"), "# Mine\n");
    const questions: string[] = [];
    const no = await init(dir, [], {
      ask: async (q) => {
        questions.push(q);
        return false;
      },
    });
    expect(questions).toEqual(["Apply this change to AGENTS.md? [y/N] "]);
    expect(no.out).toMatch(/\+ ## Kostprobe/);
    expect(await read(dir, "AGENTS.md")).toBe("# Mine\n");

    await init(dir, [], { ask: async () => true });
    expect(await read(dir, "AGENTS.md")).toMatch(/^# Mine\n\n<!-- kostprobe:begin -->/);
  });

  it("prints the diff and skips AGENTS.md when not a terminal", async () => {
    const dir = await copyFixture("tw4.0");
    const r = await init(dir, []);
    expect(r.out).toMatch(/re-run with --yes/);
    await expect(read(dir, "AGENTS.md")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("skips .claude/skills when the Claude Code plugin is enabled", async () => {
    const dir = await copyFixture("tw4-latest");
    await mkdir(join(dir, ".claude"));
    await writeFile(
      join(dir, ".claude/settings.json"),
      '{"enabledPlugins":{"kostprobe@kostprobe":true}}',
    );
    const r = await init(dir, ["--yes"]);
    expect(r.out).toContain("plugin found");
    expect(await readdir(join(dir, ".claude"))).toEqual(["settings.json"]);
  });

  it("gives E_TAILWIND without Tailwind", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kp-init-none-"));
    await expect(init(dir, ["--yes"])).rejects.toMatchObject({ code: "E_TAILWIND" });
    await expect(readdir(dir)).resolves.toEqual([]);
  });
});

describe("mcpCommand", () => {
  it("uses npx only when running from the npx cache", () => {
    expect(mcpCommand("/home/u/.npm/_npx/ab12/node_modules/kostprobe/dist/cli.js")[0]).toBe("npx");
    expect(
      mcpCommand("/tmp/bunx-1000-kostprobe@latest/node_modules/kostprobe/dist/cli.js"),
    ).toEqual(["bunx", "kostprobe", "mcp"]);
    expect(mcpCommand("/src/kostprobe/dist/cli.js")).toEqual([
      "node",
      "/src/kostprobe/dist/cli.js",
      "mcp",
    ]);
  });
});
