import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KpError } from "../src/errors.ts";
import { twinPath } from "../src/schema/common.ts";
import { Config, EventBody, Round } from "../src/schema/files.ts";
import { parse } from "../src/schema/parse.ts";
import { TwinFile, tools } from "../src/schema/tools.ts";

const sample = (f: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(import.meta.dirname, "formats/v1", f), "utf8")) as Record<
    string,
    unknown
  >;

function schemaError(fn: () => unknown): KpError {
  try {
    fn();
  } catch (e) {
    if (e instanceof KpError) return e;
    throw e;
  }
  throw new Error("expected a KpError");
}

describe("parse", () => {
  it("names the failing field in the hint", () => {
    const e = schemaError(() =>
      parse(Config, { ...sample("config.json"), tailwind: "v5" }, "config.json"),
    );
    expect(e.code).toBe("E_SCHEMA");
    expect(e.hint).toContain("`tailwind`");
  });

  it("rejects unknown fields (typos) but allows $schema", () => {
    expect(
      schemaError(() => parse(Config, { ...sample("config.json"), tailwnd: 1 }, "c")).code,
    ).toBe("E_SCHEMA");
    expect(() => parse(Config, sample("config.json"), "c")).not.toThrow();
  });
});

describe("twinPath", () => {
  it.each(["screens/home.html", "blocks/card.html", "assets/fonts/inter.woff2"])(
    "accepts %s",
    (p) => expect(twinPath.safeParse(p).success).toBe(true),
  );

  it.each([
    "/etc/passwd",
    "C:/x",
    "screens/../versions.jsonl",
    "versions.jsonl",
    ".objects/abc",
    "screens/a\0.html",
    "screens\\a.html",
    "screens/",
  ])("rejects %j", (p) => expect(twinPath.safeParse(p).success).toBe(false));
});

describe("round rules", () => {
  it("requires recommended to be one of the items", () => {
    const e = schemaError(() =>
      parse(Round, { ...sample("round.json"), recommended: "c" }, "round"),
    );
    expect(e.hint).toContain("`recommended`");
  });

  it("rejects duplicate item ids", () => {
    const r = sample("round.json");
    const items = r.items as unknown[];
    expect(Round.safeParse({ ...r, items: [items[0], items[0]] }).success).toBe(false);
  });

  it("never allows 'current' as an item id", () => {
    const r = sample("round.json");
    const [a] = r.items as Record<string, unknown>[];
    expect(Round.safeParse({ ...r, items: [{ ...a, id: "current" }] }).success).toBe(false);
  });
});

describe("tool inputs", () => {
  it("only allows base64 under assets/", () => {
    expect(TwinFile.safeParse({ path: "screens/a.html", base64: "aGk=" }).success).toBe(false);
    expect(TwinFile.safeParse({ path: "assets/a.png", base64: "aGk=" }).success).toBe(true);
  });

  it("caps await_feedback at 45 s", () => {
    expect(
      tools.await_feedback.input.safeParse({ roundId: "r-20261220-k3f7qa", maxWaitSeconds: 46 })
        .success,
    ).toBe(false);
  });

  it("propose_rules needs text, scope and category unless ruleId is set", () => {
    const p = tools.propose_rules.input;
    const roundId = "r-20261220-k3f7qa";
    expect(p.safeParse({ roundId, rules: [{ text: "x" }] }).success).toBe(false);
    expect(p.safeParse({ roundId, rules: [{ ruleId: "t1", polarity: "against" }] }).success).toBe(
      true,
    );
    expect(
      p.safeParse({ roundId, rules: [{ text: "x", scope: "global", category: "visual" }] }).success,
    ).toBe(true);
  });

  it("event bodies carry no reviewer (the daemon adds it)", () => {
    expect(
      EventBody.safeParse({ type: "pick", itemId: "a", reviewer: { kind: "owner" } }).success,
    ).toBe(false);
  });
});
