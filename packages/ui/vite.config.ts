import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss()],
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  // The daemon serves the build with a strict CSP (no inline script), see daemon/ui.ts.
  build: { modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
});
