import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { run } from "../src/main.ts";

describe("run", () => {
  it("prints the package version", () => {
    expect(run(["--version"])).toEqual({ code: 0, out: `${pkg.version}\n` });
  });

  it("rejects unknown commands with exit code 2", () => {
    expect(run(["nope"]).code).toBe(2);
  });
});
