import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { writeAtomic } from "./daemon/files.ts";
import { Config } from "./schema/files.ts";
import { detectTailwind } from "./tailwind/detect.ts";

export const CONFIG_SCHEMA_URL = "https://unpkg.com/kostprobe/schemas/config.schema.json";
const LAYOUT = ["twin/screens", "twin/blocks", "twin/assets", "rounds", "taste"];
const LEAN_IGNORES = ["kostprobe/twin/.objects/", "kostprobe/rounds/*/branches/"];
const BEGIN = "<!-- kostprobe:begin -->";
const END = "<!-- kostprobe:end -->";
export const AGENTS_SECTION = `${BEGIN}
## Kostprobe
Before building a new UI feature or a broad design change, follow the kostprobe skill (\`.agents/skills/kostprobe/SKILL.md\`): show 1–2 clickable prototypes with the kostprobe MCP tools.
Treat the accepted taste rules in \`kostprobe/taste/taste.md\` as requirements.
${END}`;

/**
 * The command that starts the MCP server: `npx -y kostprobe mcp` or `bunx kostprobe mcp` when run
 * from that tool's temporary cache, else this CLI by absolute path (a local build or a global
 * install).
 */
export function mcpCommand(cliPath?: string): [string, ...string[]] {
  if (cliPath && /[\\/]bunx-[^\\/]*[\\/]/.test(cliPath)) return ["bunx", "kostprobe", "mcp"];
  return !cliPath || /[\\/]_npx[\\/]/.test(cliPath)
    ? ["npx", "-y", "kostprobe", "mcp"]
    : ["node", cliPath, "mcp"];
}

function snippets([command, ...args]: [string, ...string[]]): string {
  const json = JSON.stringify({ mcpServers: { kostprobe: { command, args } } });
  const shell = [command, ...args].map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(" ");
  return `MCP config (pick your agent):
  Claude Code:  claude mcp add kostprobe -- ${shell}
                (or in .mcp.json: ${json})
  Codex:        in ~/.codex/config.toml:
                [mcp_servers.kostprobe]
                command = ${JSON.stringify(command)}
                args = ${JSON.stringify(args)}
  Cursor:       in .cursor/mcp.json: ${json}
`;
}

export interface InitOptions {
  root: string;
  env: NodeJS.ProcessEnv;
  lean: boolean;
  /** Path of the running CLI; decides the MCP command in the printed snippets. */
  cliPath?: string;
  /** --yes: accept the AGENTS.md change without asking. */
  yes: boolean;
  /** Asks a y/N question; only set on a TTY. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
  out: (s: string) => void;
}

/** The shipped skill: `skills/` next to the bundle (dist/) or at the repo root (source). */
async function shippedSkill(): Promise<string> {
  for (let dir = import.meta.dirname; ; dir = dirname(dir)) {
    const p = join(dir, "skills/kostprobe/SKILL.md");
    if (existsSync(p)) return readFile(p, "utf8");
    if (dirname(dir) === dir)
      throw new Error("skills/kostprobe/SKILL.md is missing from the package.");
  }
}

/**
 * The Claude Code plugin counts as installed when `enabledPlugins` has a `kostprobe@…` key set
 * to true in the project's `.claude/settings{,.local}.json` or the user's `settings.json`
 * (`$CLAUDE_CONFIG_DIR`, default `~/.claude`).
 */
export async function claudePluginInstalled(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const userDir = env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  for (const f of [
    join(root, ".claude/settings.json"),
    join(root, ".claude/settings.local.json"),
    join(userDir, "settings.json"),
  ]) {
    try {
      const s = JSON.parse(await readFile(f, "utf8")) as {
        enabledPlugins?: Record<string, unknown>;
      };
      if (
        Object.entries(s.enabledPlugins ?? {}).some(
          ([k, v]) => k.startsWith("kostprobe@") && v === true,
        )
      )
        return true;
    } catch {
      // Missing or not JSON: no plugin there.
    }
  }
  return false;
}

/** AGENTS.md with our section added or replaced in place. */
export function mergeAgentsSection(existing: string): string {
  const start = existing.indexOf(BEGIN);
  const end = existing.indexOf(END, start);
  if (start >= 0 && end >= 0)
    return existing.slice(0, start) + AGENTS_SECTION + existing.slice(end + END.length);
  if (!existing.trim()) return `${AGENTS_SECTION}\n`;
  return `${existing.trimEnd()}\n\n${AGENTS_SECTION}\n`;
}

/** Changed lines only, as `-`/`+`: enough for a section that is appended or replaced. */
export function lineDiff(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail))
    tail++;
  return [
    ...a.slice(head, a.length - tail).map((l) => `- ${l}`),
    ...b.slice(head, b.length - tail).map((l) => `+ ${l}`),
  ].join("\n");
}

async function readText(path: string): Promise<string> {
  return readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return "";
    throw e;
  });
}

/** `kostprobe init`. Safe to re-run: it never duplicates a line or overwrites config.json. */
export async function init(o: InitOptions): Promise<void> {
  const tw = await detectTailwind(o.root);
  o.out(
    `✓ tailwindcss ${tw.version}, CSS entry ${tw.css}${tw.config ? `, config ${tw.config}` : ""}\n`,
  );
  if (tw.fonts) o.out(`✓ fonts: ${tw.fonts.map((f) => f.family).join(", ")}\n`);

  const kp = join(o.root, "kostprobe");
  for (const d of LAYOUT) await mkdir(join(kp, d), { recursive: true });
  const configPath = join(kp, "config.json");
  if (existsSync(configPath)) o.out("✓ kostprobe/config.json exists, kept as is\n");
  else {
    const config = Config.parse({
      schemaVersion: 1,
      $schema: CONFIG_SCHEMA_URL,
      css: { css: tw.css, ...(tw.config ? { config: tw.config } : {}) },
      tailwind: "auto",
      ...(tw.fonts ? { fonts: tw.fonts } : {}),
      viewport: { width: 390, height: 844, deviceScaleFactor: 3 },
      bootstrap: "grow",
    });
    await writeAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`);
    o.out("✓ wrote kostprobe/config.json\n");
  }

  const skill = await shippedSkill();
  const skillDirs = [".agents/skills/kostprobe"];
  if (await claudePluginInstalled(o.root, o.env))
    o.out("✓ Claude Code plugin found, skipped .claude/skills/\n");
  else skillDirs.push(".claude/skills/kostprobe");
  for (const d of skillDirs) {
    await writeAtomic(join(o.root, d, "SKILL.md"), skill);
    o.out(`✓ wrote ${d}/SKILL.md\n`);
  }

  if (o.lean) {
    const path = join(o.root, ".gitignore");
    const text = await readText(path);
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const add = LEAN_IGNORES.filter((l) => !have.has(l));
    if (add.length) {
      const sep = text && !text.endsWith("\n") ? "\n" : "";
      await writeAtomic(path, `${text}${sep}${add.join("\n")}\n`);
    }
    o.out(`✓ .gitignore ${add.length ? `gained ${add.join(", ")}` : "already lean"}\n`);
  }

  const agentsPath = join(o.root, "AGENTS.md");
  const before = await readText(agentsPath);
  const after = mergeAgentsSection(before);
  if (after === before) o.out("✓ AGENTS.md section is up to date\n");
  else {
    o.out(`AGENTS.md changes:\n${lineDiff(before, after)}\n`);
    const ok = o.yes || (o.ask ? await o.ask("Apply this change to AGENTS.md? [y/N] ") : false);
    if (ok) {
      await writeAtomic(agentsPath, after);
      o.out("✓ updated AGENTS.md\n");
    } else
      o.out(`✗ skipped AGENTS.md${o.ask ? "" : " (not a terminal; re-run with --yes to apply)"}\n`);
  }

  o.out(`\n${snippets(mcpCommand(o.cliPath))}`);
}
