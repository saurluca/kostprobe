import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Format, formats, load } from "../src/migrations/index.ts";

const root = join(import.meta.dirname, "formats");
const samples = readdirSync(root).flatMap((dir) =>
  readdirSync(join(root, dir)).map((file) => ({ dir, file })),
);

describe("every sample of every past schemaVersion migrates and parses", () => {
  it("has a sample for every format", () => {
    const covered = new Set(samples.map((s) => s.file.replace(/\.jsonl?$/, "")));
    expect([...covered].sort()).toEqual(Object.keys(formats).sort());
  });

  it.each(samples)("$dir/$file", ({ dir, file }) => {
    const format = file.replace(/\.jsonl?$/, "") as Format;
    const text = readFileSync(join(root, dir, file), "utf8");
    const docs = file.endsWith(".jsonl")
      ? text
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as unknown)
      : [JSON.parse(text) as unknown];
    for (const doc of docs) expect(() => load(format, doc)).not.toThrow();
  });
});

describe("load", () => {
  it("rejects a newer schemaVersion with an upgrade hint", () => {
    expect(() => load("lockfile", { schemaVersion: 2 })).toThrow(
      expect.objectContaining({ code: "E_SCHEMA", hint: expect.stringContaining("Upgrade") }),
    );
  });

  it("rejects a missing schemaVersion", () => {
    expect(() => load("config", {})).toThrow(expect.objectContaining({ code: "E_SCHEMA" }));
  });

  it("runs migration steps before validating", async () => {
    const { steps } = await import("../src/migrations/index.ts");
    const step = vi.fn((d: Record<string, unknown>) => d);
    steps.lockfile[1] = step;
    try {
      // Pretend the current version is 2: the v1 → v2 step must run, then validation happens.
      expect(() => load("lockfile", { schemaVersion: 1 }, 2)).toThrow(/^Invalid lockfile/);
      expect(step).toHaveBeenCalledOnce();
    } finally {
      delete steps.lockfile[1];
    }
  });
});
