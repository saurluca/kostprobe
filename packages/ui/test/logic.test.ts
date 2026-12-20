import { describe, expect, it } from "vitest";
import { parseSse, takeToken } from "../src/api.ts";
import {
  chipLabels,
  columnOrder,
  defaultDirection,
  keyAction,
  shuffle,
  submitEvents,
} from "../src/logic.ts";

const items = ["a", "b", "c"].map((id) => ({ id }));

describe("column order", () => {
  it("puts current first and shuffles items deterministically per round id", () => {
    const one = columnOrder({ id: "r-20261220-aaaaaa", items } as never);
    expect(one[0]).toBe("current");
    expect(one.slice(1).sort()).toEqual(["a", "b", "c"]);
    expect(columnOrder({ id: "r-20261220-aaaaaa", items } as never)).toEqual(one);
    const orders = new Set(
      ["k3f7qa", "abcdef", "zzzzzz", "q2q2q2", "mnopqr", "aaaaab"].map((s) =>
        columnOrder({ id: `r-20261220-${s}`, items } as never).join(),
      ),
    );
    expect(orders.size).toBeGreaterThan(1);
  });

  it("keeps every element", () => {
    expect(shuffle([1, 2, 3, 4, 5], "x").sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("direction default", () => {
  it("is on_track when the agent's pick wins, else refine", () => {
    expect(defaultDirection("a", "a")).toBe("on_track");
    expect(defaultDirection("b", "a")).toBe("refine");
    expect(defaultDirection("current", "a")).toBe("refine");
    expect(defaultDirection(undefined, "a")).toBe("refine");
  });
});

describe("submit events", () => {
  it("posts non-empty reasons, then the pick, then submit", () => {
    expect(
      submitEvents("b", "refine", {
        a: { chips: [], note: "  " },
        b: { chips: ["love-it"], note: " great " },
        current: { chips: ["too-plain"], note: "" },
      }),
    ).toEqual([
      { type: "reason", itemId: "b", chips: ["love-it"], note: "great" },
      { type: "reason", itemId: "current", chips: ["too-plain"] },
      { type: "pick", itemId: "b" },
      { type: "submit", direction: "refine" },
    ]);
  });
});

describe("keys", () => {
  const key = (key: string, init: KeyboardEventInit = {}, target?: HTMLElement) => {
    const e = new KeyboardEvent("keydown", { key, ...init });
    if (target) Object.defineProperty(e, "target", { value: target });
    return e;
  };
  it("maps 1–4, R and Cmd/Ctrl+Enter", () => {
    expect(keyAction(key("1"))).toEqual({ kind: "focus", column: 0 });
    expect(keyAction(key("4"))).toEqual({ kind: "focus", column: 3 });
    expect(keyAction(key("5"))).toBeUndefined();
    expect(keyAction(key("Enter"))).toBeUndefined(); // The focused Pick button handles it.
    expect(keyAction(key("r"))).toEqual({ kind: "note" });
    expect(keyAction(key("Enter", { ctrlKey: true }))).toEqual({ kind: "submit" });
    expect(keyAction(key("Enter", { metaKey: true }))).toEqual({ kind: "submit" });
  });
  it("leaves typing alone except Cmd/Ctrl+Enter", () => {
    const ta = document.createElement("textarea");
    expect(keyAction(key("1", {}, ta))).toBeUndefined();
    expect(keyAction(key("r", {}, ta))).toBeUndefined();
    expect(keyAction(key("Enter", { ctrlKey: true }, ta))).toEqual({ kind: "submit" });
  });
});

describe("chip labels", () => {
  it("localises by language and falls back to English", () => {
    expect(chipLabels("de-DE")["love-it"]).toBe("Gefällt mir");
    expect(chipLabels("fr")["love-it"]).toBe("Love it");
    expect(chipLabels()["too-busy"]).toBe("Too busy");
  });
});

describe("token", () => {
  it("moves #t= into sessionStorage and strips it from the URL", () => {
    history.replaceState(null, "", "/r/p/r-1?x=1#t=secret");
    expect(takeToken()).toBe("secret");
    expect(location.hash).toBe("");
    expect(location.pathname + location.search).toBe("/r/p/r-1?x=1");
    expect(sessionStorage.getItem("kostprobe.token")).toBe("secret");
    history.replaceState(null, "", "/");
    expect(takeToken()).toBe("secret");
  });
});

describe("SSE parsing", () => {
  it("returns complete events, drops comments and keeps the rest", () => {
    const { events, rest } = parseSse(
      ': connected\n\nevent: round\ndata: {"id":1}\n\ndata: a\ndata: b\n\nevent: x\nda',
    );
    expect(events).toEqual([
      { event: "round", data: '{"id":1}' },
      { event: "message", data: "a\nb" },
    ]);
    expect(rest).toBe("event: x\nda");
  });
});
