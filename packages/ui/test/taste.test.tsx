import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRules, RuleView } from "../src/api.ts";
import { RoundRules, TastePage } from "../src/taste.tsx";

const R1 = "r-20261220-k3f7qa";
const rule = (over: Partial<RuleView>): RuleView => ({
  id: "t1",
  text: "Keep screens calm",
  scope: "global",
  category: "visual",
  status: "accepted",
  strength: 0.6,
  evidence: [{ roundId: R1, at: "2026-12-20T10:00:00.000Z", polarity: "for", quote: "too busy" }],
  createdAt: "2026-12-20T10:00:00.000Z",
  effectiveStrength: 0.6,
  stale: false,
  conflict: false,
  ...over,
});

let projects: ProjectRules[];
let patched: { url: string; body: unknown }[];
let root: HTMLElement;

beforeEach(() => {
  patched = [];
  projects = [
    {
      projectId: "p1",
      project: "demo",
      rules: [
        rule({ id: "t1", status: "proposed", strength: 0, effectiveStrength: 0 }),
        rule({ id: "t2", text: "Label every field", category: "copy", scope: { tags: ["forms"] } }),
        rule({ id: "t3", text: "Strong but contested", conflict: true, effectiveStrength: 0.8 }),
        rule({ id: "t4", text: "Long ago", stale: true, effectiveStrength: 0.1, evidence: [] }),
        rule({ id: "t5", text: "Said no", status: "rejected" }),
      ],
    },
  ];
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    if (url === "/events") return Promise.resolve(new Response(null, { status: 401 }));
    if (init.method === "PATCH") {
      patched.push({ url, body: JSON.parse(String(init.body)) });
      return Promise.resolve(Response.json({ rule: rule({}) }));
    }
    return Promise.resolve(Response.json({ projects }));
  });
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
});

const mount = async (el: preact.ComponentChild) => {
  await act(() => {
    render(el, root);
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));
const headings = () => [...root.querySelectorAll("h3, summary")].map((h) => h.textContent);
const card = (text: string) =>
  [...root.querySelectorAll("li")].find((l) => l.textContent.includes(text)) as HTMLElement;
const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;

describe("taste page", () => {
  it("orders proposed, conflicts, accepted by category, then stale collapsed", async () => {
    await mount(<TastePage token="tok" />);
    expect(root.textContent).toContain("demo");
    expect(headings()).toEqual([
      "Proposed (1)",
      "Conflicts (1)",
      "Copy (1)",
      "Stale rules (1)",
      "Stale (1)",
    ]);
    expect(root.querySelector("details")?.open).toBe(false);
    expect(root.textContent).not.toContain("Said no");
    // Status is written out, not only coloured.
    expect(card("Strong but contested").textContent).toContain("Conflict:");
    expect(card("Label every field").textContent).toContain("Accepted · strength 0.6");
    expect(card("Keep screens calm").textContent).toContain("“too busy”");
  });

  it("accepts, rejects and retires", async () => {
    await mount(<TastePage token="tok" />);
    await act(() => button(card("Keep screens calm"), "Accept").click());
    await flush();
    await act(() => button(card("Keep screens calm"), "Reject").click());
    await flush();
    await act(() => button(card("Label every field"), "Retire").click());
    await flush();
    expect(patched).toEqual([
      { url: "/api/projects/p1/rules/t1", body: { status: "accepted" } },
      { url: "/api/projects/p1/rules/t1", body: { status: "rejected" } },
      { url: "/api/projects/p1/rules/t2", body: { status: "retired" } },
    ]);
  });

  it("edits a proposed rule and accepts it in one step", async () => {
    await mount(<TastePage token="tok" />);
    await act(() => button(card("Keep screens calm"), "Edit").click());
    const input = root.querySelector<HTMLInputElement>("input#rule-t1") as HTMLInputElement;
    await act(() => {
      input.value = "Keep every screen calm";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() => input.form?.requestSubmit());
    await flush();
    expect(patched).toEqual([
      {
        url: "/api/projects/p1/rules/t1",
        body: { text: "Keep every screen calm", status: "accepted" },
      },
    ]);
  });

  it("says when there are no projects", async () => {
    projects = [];
    await mount(<TastePage token="tok" />);
    expect(root.textContent).toContain("No projects yet");
  });
});

describe("rules after submit", () => {
  it("lists only this round's rules, and waits while there are none", async () => {
    await mount(<RoundRules token="tok" projectId="p1" roundId={R1} />);
    expect([...root.querySelectorAll("li")].map((l) => l.querySelector("p")?.textContent)).toEqual([
      "Keep screens calm",
      "Label every field",
      "Strong but contested",
      "Said no",
    ]);
    render(null, root);
    await mount(<RoundRules token="tok" projectId="p1" roundId="r-20261220-zzzzzz" />);
    expect(root.textContent).toContain("Waiting for your agent");
  });
});
