import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/kostprobe/test/**/*.test.ts"],
          exclude: ["packages/kostprobe/test/integration/**"],
          environment: "node",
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
