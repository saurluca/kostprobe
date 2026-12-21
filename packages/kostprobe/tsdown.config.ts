import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  dts: false,
  clean: true,
  outExtensions: () => ({ js: ".js" }),
  copy: [
    // The skill lives at the repo root (shared with the Claude Code plugin); `init` reads it from dist/.
    { from: "../../skills/kostprobe/SKILL.md", to: "dist/skills/kostprobe" },
    // The review UI is built by packages/ui first (root `bun run build`); serveUi reads dist/ui.
    { from: "../ui/dist", to: "dist", rename: "ui" },
    // The share Worker, bundled by packages/worker first; connect and share_round upload it.
    { from: "../worker/dist/worker.js", to: "dist/worker" },
  ],
});
