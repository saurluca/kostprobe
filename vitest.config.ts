import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/kostprobe/test/**/*.test.ts"],
          exclude: ["packages/kostprobe/test/{integration,fixtures}/**"],
          environment: "node",
        },
      },
      {
        test: {
          name: "fixtures",
          include: ["packages/kostprobe/test/fixtures/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        extends: "./packages/ui/vite.config.ts",
        test: {
          name: "ui",
          root: "packages/ui",
          include: ["test/**/*.test.{ts,tsx}"],
          environment: "jsdom",
        },
      },
      {
        test: {
          name: "integration",
          include: ["packages/kostprobe/test/integration/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["packages/kostprobe/src/**"],
      exclude: ["packages/kostprobe/src/cli.ts"],
      thresholds: { lines: 80 },
    },
  },
});
