import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderTaste, ruleView } from "../src/daemon/taste.ts";
import type { Rule } from "../src/schema/files.ts";
import { tools } from "../src/schema/tools.ts";
import { type Harness, harness } from "./helpers/mcp.ts";

const T0 = "2026-12-01T00:00:00.000Z";
const day = (n: number) => new Date(Date.parse(T0) + n * 86_400_000).toISOString();

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: "t1",
  text: "Use at most one accent colour per screen",
  scope: "global",
  category: "visual",
  status: "accepted",
  strength: 0.6,
  evidence: [{ roundId: "r-20261201-aaaaaa", at: T0, polarity: "for" }],
  createdAt: T0,
  lastConfirmedAt: T0,
  ...over,
});

describe("ruleView (fake time)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  it("halves the effective strength every 90 days, never the stored one", () => {
    vi.setSystemTime(T0);
    expect(ruleView(rule()).effectiveStrength).toBe(0.6);
    vi.setSystemTime(day(90));
    const v = ruleView(rule());
    expect(v.effectiveStrength).toBe(0.3);
    expect(v.strength).toBe(0.6);
    expect(v.stale).toBe(false);
  });

  it("marks an accepted rule stale below 0.25, but never a proposed one", () => {
    vi.setSystemTime(day(120));
    expect(ruleView(rule()).stale).toBe(true);
    expect(ruleView(rule({ status: "proposed", strength: 0 })).stale).toBe(false);
  });

  it("shows a conflict for newer 'against' evidence on a strong rule only", () => {
    vi.setSystemTime(day(2));
    const against = { roundId: "r-20261202-bbbbbb", at: day(1), polarity: "against" } as const;
    const strong = rule({ strength: 0.9, evidence: [...rule().evidence, against] });
    expect(ruleView(strong).conflict).toBe(true);
    expect(ruleView({ ...strong, strength: 0.4 }).conflict).toBe(false);
    expect(ruleView({ ...strong, lastConfirmedAt: day(2) }).conflict).toBe(false);
    expect(ruleView(rule({ strength: 0.9 })).conflict).toBe(false);
  });
});

describe("renderTaste", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(day(9));
  });
  afterEach(() => vi.useRealTimers());

  it("matches the golden file", async () => {
    const rules = [
      rule(),
      rule({
        id: "t2",
        text: "Say what a button does, not OK",
        category: "copy",
        strength: 0.8,
        scope: { screens: ["settings"], tags: ["forms"] },
      }),
      rule({ id: "t3", text: "Group settings in lists", category: "flow", strength: 0.9 }),
      rule({ id: "t4", text: "Old and faded", lastConfirmedAt: "2026-01-01T00:00:00.000Z" }),
      rule({ id: "t5", text: "Only proposed", status: "proposed", strength: 0 }),
      rule({ id: "t6", text: "Rejected", status: "rejected" }),
      rule({ id: "t7", text: "Stronger visual rule", strength: 0.7, evidence: [] }),
    ];
    await expect(renderTaste(rules.map(ruleView))).toMatchFileSnapshot("__golden__/taste/taste.md");
  });

  it("says so when there are no accepted rules", () => {
    expect(renderTaste([])).toContain("No accepted rules yet.");
  });
});

describe("taste tools", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    await h.call("twin_write", {
      files: [
        {
          path: "screens/settings.html",
          html: '<meta name="kp-screen" content=\'{"tags":["forms"]}\'><h1>Settings</h1>',
        },
        { path: "screens/home.html", html: "<h1>Home</h1>" },
      ],
    });
  });
  afterEach(() => h.close());

  const ok = async (name: string, args: Record<string, unknown>) => {
    const r = await h.call(name, args);
    expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
    return r.structuredContent;
  };
  const err = async (name: string, args: Record<string, unknown>) => {
    const r = await h.call(name, args);
    expect(r.isError).toBe(true);
    return (r.structuredContent as { code: string }).code;
  };
  const taste = async (args: Record<string, unknown> = {}) =>
    tools.get_taste.output.parse(await ok("get_taste", args));
  const api = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${h.daemon.lock.port}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${h.daemon.lock.token}`, ...init.headers },
    });
  const patch = (projectId: string, id: string, body: unknown) =>
    api(`/api/projects/${projectId}/rules/${id}`, { method: "PATCH", body: JSON.stringify(body) });

  async function round() {
    const r = tools.start_round.output.parse(
      await ok("start_round", {
        title: "Home",
        brief: "Which home?",
        items: [
          {
            id: "a",
            label: "Busy",
            bet: "More is more",
            entry: "home",
            files: [{ path: "screens/home.html", html: "<h1>Busy</h1>" }],
          },
        ],
        recommended: "a",
      }),
    );
    return { roundId: r.roundId, projectId: (/\/r\/([0-9a-f]{12})\//.exec(r.url) ?? [])[1] ?? "" };
  }

  it("proposes, accepts over HTTP, adds evidence and renders taste.md", async () => {
    const { roundId, projectId } = await round();
    expect(await taste()).toEqual({ markdown: expect.any(String), rules: [] });
    const first = await ok("propose_rules", {
      roundId,
      rules: [
        {
          text: "Keep screens calm",
          scope: "global",
          category: "visual",
          evidenceItemId: "a",
          quote: "too busy",
        },
        { text: "Forms label every field", scope: { tags: ["forms"] }, category: "copy" },
      ],
    });
    expect(first).toEqual({ proposed: ["t1", "t2"], updated: [] });
    const proposed = await taste();
    expect(proposed.rules.map((r) => [r.id, r.status, r.strength])).toEqual([
      ["t1", "proposed", 0],
      ["t2", "proposed", 0],
    ]);
    expect(proposed.rules[0]?.evidence[0]).toMatchObject({
      roundId,
      itemId: "a",
      quote: "too busy",
    });

    const res = await patch(projectId, "t1", {
      status: "accepted",
      text: "Keep every screen calm",
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rule: Rule }).rule).toMatchObject({
      status: "accepted",
      strength: 0.6,
      text: "Keep every screen calm",
    });
    expect((await patch(projectId, "t2", { status: "rejected" })).status).toBe(200);

    expect(await ok("propose_rules", { roundId, rules: [{ ruleId: "t1" }] })).toEqual({
      proposed: [],
      updated: ["t1"],
    });
    const after = await taste();
    expect(after.rules.map((r) => [r.id, r.strength])).toEqual([["t1", 0.7]]);
    expect(after.markdown).toContain(
      `- Keep every screen calm (t1, global, strength 0.7, ${roundId})`,
    );
    const md = await readFile(join(h.root, "kostprobe/taste/taste.md"), "utf8");
    expect(md).toBe(after.markdown);

    await ok("propose_rules", { roundId, rules: [{ ruleId: "t1", polarity: "against" }] });
    expect((await taste()).rules[0]?.strength).toBe(0.5);

    const all = (await (await api("/api/rules")).json()) as {
      projects: { projectId: string; rules: Rule[] }[];
    };
    expect(all.projects).toEqual([
      expect.objectContaining({ projectId, rules: [expect.anything(), expect.anything()] }),
    ]);
  });

  it("filters by category and by screens (ids and tags)", async () => {
    const { roundId } = await round();
    await ok("propose_rules", {
      roundId,
      rules: [
        { text: "Calm", scope: "global", category: "visual" },
        { text: "Form copy", scope: { tags: ["forms"] }, category: "copy" },
        { text: "Home only", scope: { screens: ["home"] }, category: "flow" },
        { text: "Card block", scope: { blocks: ["card"] }, category: "visual" },
      ],
    });
    const ids = async (args: Record<string, unknown>) => (await taste(args)).rules.map((r) => r.id);
    expect(await ids({ category: "copy" })).toEqual(["t2"]);
    expect(await ids({ screens: ["settings"] })).toEqual(["t1", "t2", "t4"]);
    expect(await ids({ screens: ["home"] })).toEqual(["t1", "t3", "t4"]);
    expect(await ids({ screens: ["missing"] })).toEqual(["t1", "t4"]);
  });

  it("rejects unknown rounds, items, rules and bad patches", async () => {
    const { roundId, projectId } = await round();
    const r = { text: "X", scope: "global", category: "other" };
    expect(await err("propose_rules", { roundId: "r-20261201-aaaaaa", rules: [r] })).toBe(
      "E_NOT_FOUND",
    );
    expect(await err("propose_rules", { roundId, rules: [{ ...r, evidenceItemId: "b" }] })).toBe(
      "E_SCHEMA",
    );
    expect(await err("propose_rules", { roundId, rules: [{ ruleId: "t9" }] })).toBe("E_NOT_FOUND");
    expect(await err("propose_rules", { roundId, rules: [{ text: "No scope" }] })).toBe("E_SCHEMA");
    expect((await patch(projectId, "t9", { status: "accepted" })).status).toBe(404);
    expect((await patch("000000000000", "t1", { status: "accepted" })).status).toBe(404);
    await ok("propose_rules", { roundId, rules: [r] });
    expect((await patch(projectId, "t1", { status: "proposed" })).status).toBe(400);
    expect((await patch(projectId, "t1", {})).status).toBe(400);
    expect((await api(`/api/projects/${projectId}/rules/t1`)).status).toBe(404);
  });
});
