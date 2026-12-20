import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGENTS_SECTION,
  claudePluginInstalled,
  lineDiff,
  mergeAgentsSection,
} from "../src/init.ts";

describe("mergeAgentsSection", () => {
  it("creates, appends and is idempotent", () => {
    expect(mergeAgentsSection("")).toBe(`${AGENTS_SECTION}\n`);
    const once = mergeAgentsSection("# Rules\n\n- be nice\n\n\n");
    expect(once).toBe(`# Rules\n\n- be nice\n\n${AGENTS_SECTION}\n`);
    expect(mergeAgentsSection(once)).toBe(once);
  });

  it("replaces an older section in place", () => {
    const old = "# A\n<!-- kostprobe:begin -->\nold text\n<!-- kostprobe:end -->\n# B\n";
    expect(mergeAgentsSection(old)).toBe(`# A\n${AGENTS_SECTION}\n# B\n`);
  });
});

describe("lineDiff", () => {
  it("shows only the changed lines", () => {
    expect(lineDiff("a\nold\nb", "a\nnew\nnewer\nb")).toBe("- old\n+ new\n+ newer");
    expect(lineDiff("a\n", "a\n\nb\n")).toBe("+ b\n+ ");
  });
});

describe("claudePluginInstalled", () => {
  it("reads enabledPlugins from project and user settings", async () => {
    const root = await mkdtemp(join(tmpdir(), "kp-plugin-"));
    const user = await mkdtemp(join(tmpdir(), "kp-claude-"));
    const env = { CLAUDE_CONFIG_DIR: user };
    expect(await claudePluginInstalled(root, env)).toBe(false);

    await writeFile(join(user, "settings.json"), '{"enabledPlugins":{"kostprobe@x":false}}');
    expect(await claudePluginInstalled(root, env)).toBe(false);

    await mkdir(join(root, ".claude"));
    await writeFile(join(root, ".claude/settings.local.json"), "not json");
    await writeFile(join(root, ".claude/settings.json"), '{"enabledPlugins":{"kostprobe@x":true}}');
    expect(await claudePluginInstalled(root, env)).toBe(true);
  });
});
