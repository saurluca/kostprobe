import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "../src/errors.ts";
import { RpcRequest, RulePatch } from "../src/schema/http.ts";

describe("http schemas", () => {
  it("rpc accepts known tools only", () => {
    expect(RpcRequest.safeParse({ tool: "twin_read", args: {} }).success).toBe(true);
    expect(RpcRequest.safeParse({ tool: "rm_rf", args: {} }).success).toBe(false);
  });

  it("rule patch needs status or text", () => {
    expect(RulePatch.safeParse({}).success).toBe(false);
    expect(RulePatch.safeParse({ status: "accepted" }).success).toBe(true);
    expect(RulePatch.safeParse({ status: "proposed" }).success).toBe(false);
  });
});

it("error codes match spec §5", () => {
  expect(ERROR_CODES).toMatchInlineSnapshot(`
    [
      "E_PATH",
      "E_SCRIPT",
      "E_SCHEMA",
      "E_NOT_FOUND",
      "E_ROUND_STATE",
      "E_BASE_CHANGED",
      "E_CHECK",
      "E_TAILWIND",
      "E_BROWSER",
      "E_NO_SHARE_ADAPTER",
      "E_SHARE",
      "E_TUNNEL",
      "E_DAEMON",
    ]
  `);
});
