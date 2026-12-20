import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  dts: false,
  clean: true,
  outExtensions: () => ({ js: ".js" }),
  // The review UI is built by packages/ui first (root `bun run build`); serveUi reads dist/ui.
  copy: [{ from: "../ui/dist", to: "dist", rename: "ui" }],
});
