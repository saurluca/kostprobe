import { join } from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { ASSETS_CONFIG, COMPATIBILITY_DATE } from "./src/deploy.ts";

const { run_worker_first, ...assetConfig } = ASSETS_CONFIG;

// The share Worker in workerd (Miniflare) with the bindings `kostprobe connect` sets (spec §7).
export default defineConfig({
  plugins: [
    cloudflareTest(() => ({
      main: join(import.meta.dirname, "src/index.ts"),
      miniflare: {
        compatibilityDate: COMPATIBILITY_DATE,
        d1Databases: ["DB"],
        assets: {
          directory: join(import.meta.dirname, "test/assets"),
          binding: "ASSETS",
          run_worker_first,
          assetConfig,
        },
        bindings: {
          OWNER_SECRET: "test-secret",
        },
      },
    })),
  ],
  test: { name: "worker", include: ["test/**/*.test.ts"] },
});
