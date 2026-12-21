import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoundDetail } from "../src/api.ts";
import { RoundView } from "../src/round.tsx";

const detail: RoundDetail = {
  round: {
    schemaVersion: 1,
    id: "r-20261220-k3f7qa",
    createdAt: "2026-12-20T10:00:00.000Z",
    status: "open",
    title: "Settings layout",
    brief: "Which settings layout reads fastest?",
    baseVersion: 1,
    items: [
      { id: "a", label: "Cards", bet: "Cards group better", files: {}, entry: "settings" },
      { id: "b", label: "List", bet: "A list scans faster", files: {}, entry: "settings" },
    ],
    recommended: "a",
    share: { url: "https://kp.example.workers.dev/s/0123/", expiresAt: "2026-12-23T10:00:00.000Z" },
  },
  summary: { votes: {}, reasons: [], answers: {} },
  guestVotes: [
    { name: "Ada", itemId: "b", comment: "Cleaner" },
    { name: "Bob", itemId: "b" },
  ],
  project: "demo",
  viewport: { width: 390, height: 844 },
  prototypes: { current: "/p/current", a: "/p/a", b: "/p/b" },
};

let posted: { url: string; auth: string | null; body: unknown }[];
let root: HTMLElement;

beforeEach(async () => {
  posted = [];
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    const auth = new Headers(init.headers).get("authorization");
    if (url === "/events") return Promise.resolve(new Response(null, { status: 401 }));
    if (init.method === "POST") posted.push({ url, auth, body: JSON.parse(String(init.body)) });
    return Promise.resolve(Response.json(init.method === "POST" ? { ok: true } : detail));
  });
  root = document.createElement("div");
  document.body.append(root);
  await act(() => {
    render(<RoundView token="tok" projectId="p1" roundId={detail.round.id} />, root);
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
});
afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
});

const press = (key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
    );
  });
const columns = () => [...root.querySelectorAll<HTMLElement>("section[aria-labelledby]")];
const pickButton = (col: string): HTMLButtonElement => {
  const b = root.querySelector<HTMLButtonElement>(`section[aria-labelledby=col-${col}] button`);
  if (!b) throw new Error(`no pick button for ${col}`);
  return b;
};
const button = (text: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.includes(text));

describe("round view", () => {
  it("shows the brief, current first and sandboxed frames at the viewport size", () => {
    expect(root.textContent).toContain(detail.round.brief);
    const cols = columns();
    expect(cols).toHaveLength(3);
    expect(cols[0]?.textContent).toContain("Current");
    expect(root.textContent).toContain("Agent's pick");
    for (const f of root.querySelectorAll("iframe")) {
      expect(f.getAttribute("sandbox")).toBe("allow-scripts");
      expect(f.style.width).toBe("390px");
    }
  });

  it("shows the share link and guest votes under their option", () => {
    const link = root.querySelector<HTMLAnchorElement>(`a[href="${detail.round.share?.url}"]`);
    expect(link?.rel).toBe("noreferrer");
    const list = root.querySelector('ul[aria-label="Guest votes for List"]');
    expect(list?.textContent).toBe("Ada: CleanerBob");
    expect(columns()[2]?.textContent).toContain("2 guest votes");
    expect(root.querySelector('ul[aria-label="Guest votes for Cards"]')).toBeNull();
  });

  it("works by keyboard: focus, pick, note, chips, submit", async () => {
    const order = columns().map((c) => c.getAttribute("aria-labelledby")?.slice(4));
    await press(String(order.indexOf("b") + 1));
    expect(document.activeElement).toBe(pickButton("b"));
    // Enter on a focused button clicks it; jsdom doesn't synthesise that, so click directly.
    await act(() => pickButton("b").click());
    expect(root.textContent).toContain("Pick: List");
    // Not the agent's pick, so the default direction is refine.
    expect(root.querySelector<HTMLInputElement>("input[value=refine]")?.checked).toBe(true);

    await press("r");
    const note = document.activeElement as HTMLTextAreaElement;
    expect(note.tagName).toBe("TEXTAREA");
    await act(() => {
      note.value = "cleaner";
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const loveIt = [...root.querySelectorAll("section[aria-labelledby=col-b] fieldset button")][5];
    await act(() => (loveIt as HTMLButtonElement).click());
    await press("Enter", { ctrlKey: true });
    await act(() => new Promise((r) => setTimeout(r, 0)));

    expect(posted.map((p) => p.body)).toEqual([
      { type: "reason", itemId: "b", chips: ["love-it"], note: "cleaner" },
      { type: "pick", itemId: "b" },
      { type: "submit", direction: "refine" },
    ]);
    expect(posted.every((p) => p.auth === "Bearer tok")).toBe(true);
    expect(posted[0]?.url).toBe(`/api/rounds/p1/${detail.round.id}/events`);
    expect(root.textContent).toContain("Sent to your agent");
  });

  it("defaults to on track for the agent's pick and needs a pick to submit", async () => {
    expect(button("Submit")?.disabled).toBe(true);
    await act(() => pickButton("a").click());
    expect(root.querySelector<HTMLInputElement>("input[value=on_track]")?.checked).toBe(true);
    expect(button("Submit")?.disabled).toBe(false);
  });

  it("cancels the round", async () => {
    await act(() => button("Cancel round")?.click());
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(posted.map((p) => p.body)).toEqual([{ type: "cancel" }]);
    expect(root.textContent).toContain("Round cancelled");
  });
});
