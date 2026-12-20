import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { run } from "../src/main.ts";

function io() {
  const o = { out: "", err: "" };
  return {
    o,
    io: {
      env: { KOSTPROBE_HOME: "/nonexistent" },
      cliPath: "",
      out: (s: string) => {
        o.out += s;
      },
      err: (s: string) => {
        o.err += s;
      },
    },
  };
}

describe("run", () => {
  it("prints the package version", async () => {
    const t = io();
    expect(await run(["--version"], t.io)).toBe(0);
    expect(t.o.out).toBe(`${pkg.version}\n`);
  });

  it("prints usage without a command", async () => {
    const t = io();
    expect(await run([], t.io)).toBe(0);
    expect(t.o.out).toMatch(/Usage: kostprobe/);
  });

  it("rejects unknown commands with exit code 2", async () => {
    const t = io();
    expect(await run(["nope"], t.io)).toBe(2);
    expect(t.o.err).toMatch(/Unknown command: nope/);
  });
});
