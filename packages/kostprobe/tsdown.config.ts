import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  dts: false,
  clean: true,
  // The skill lives at the repo root (shared with the Claude Code plugin); `init` reads it from dist/.
  copy: [{ from: "../../skills/kostprobe/SKILL.md", to: "dist/skills/kostprobe" }],
  outExtensions: () => ({ js: ".js" }),
});
