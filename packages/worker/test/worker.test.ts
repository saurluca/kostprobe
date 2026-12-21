import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

// The share Worker (spec §7) in workerd, with an empty D1 database (the Worker creates its tables)
// and a static asset set under test/assets, on one host as on workers.dev.
const TOKEN = "0123456789abcdef0123456789abcdef";
const ROUND = "r-20261221-abcdef";
const SECRET = "test-secret";
const VOTE = "https://share.test";
const PAGE = {
  title: "Settings <layout>",
  brief: "Which settings screen reads faster?",
  viewport: { width: 390, height: 844 },
  columns: [
    { id: "current", label: "Current", bet: "What you have now.", entry: "home" },
    { id: "a", label: "Calm", bet: "One message reads faster", entry: "home", recommended: true },
  ],
};

const fetch = (path: string, init?: RequestInit & { ip?: string }) => {
  const headers = new Headers(init?.headers);
  if (init?.ip) headers.set("cf-connecting-ip", init.ip);
  return exports.default.fetch(new Request(new URL(path, VOTE), { ...init, headers }));
};
const owner = { authorization: `Bearer ${SECRET}` };
const putShare = (token: string, body: unknown) =>
  fetch(`/api/shares/${token}`, {
    method: "PUT",
    headers: { ...owner, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const vote = (body: unknown, ip = "203.0.113.7", token = TOKEN) =>
  fetch(`/s/${token}/vote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ip,
  });

beforeEach(async () => {
  await fetch("/"); // creates the tables
  await env.DB.exec("DELETE FROM votes; DELETE FROM shares;");
  expect(
    (await putShare(TOKEN, { roundId: ROUND, expiresAt: inHours(72), page: PAGE })).status,
  ).toBe(200);
});

describe("vote page", () => {
  it("serves the escaped page with a strict CSP that frames only its own prototypes", async () => {
    const res = await fetch(`/s/${TOKEN}/`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("set-cookie")).toBeNull();
    const html = await res.text();
    expect(html).toContain("Settings &lt;layout&gt;");
    expect(html).not.toContain("<layout>");
    expect(html).toContain(`src="/p/${TOKEN}/a/home"`);
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).toContain("Agent’s pick");
    expect(html).toContain("expires in 3 days");
  });

  it("redirects to the trailing slash, 404s unknown tokens, serves its script", async () => {
    const res = await fetch(`/s/${TOKEN}`, { redirect: "manual" });
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`/s/${TOKEN}/`);
    expect((await fetch(`/s/${"f".repeat(32)}/`)).status).toBe(404);
    expect((await fetch("/s/short/")).status).toBe(404);
    expect((await fetch("/")).status).toBe(404);
    const js = await fetch("/_kp/vote.js");
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(await js.text()).toContain("kostprobe.name");
    expect((await fetch("/_kp/vote.css")).status).toBe(200);
  });
});

describe("prototypes", () => {
  const proto = fetch;

  it("serves screens and assets with the CSP sandbox (an opaque origin)", async () => {
    const res = await proto(`/p/${TOKEN}/a/home`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts; connect-src 'none'",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Option A");
    const svg = await proto(`/p/${TOKEN}/a/assets/logo.svg`);
    expect(svg.headers.get("content-type")).toContain("image/svg+xml");
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
    expect((await proto("/_kp/alpine.js")).status).toBe(200);
  });

  it("404s missing files, traversal and other tokens' contexts", async () => {
    expect((await proto(`/p/${TOKEN}/b/home`)).status).toBe(404);
    expect((await proto(`/p/${TOKEN}/a/assets/../../current/screens/home.html`)).status).toBe(404);
    expect((await proto(`/p/${TOKEN}/a/screens/home.html`)).status).toBe(404);
    expect((await proto(`/p/${"f".repeat(32)}/a/home`)).status).toBe(404);
    expect((await proto(`/p/${TOKEN}/a/home`, { method: "POST" })).status).toBe(405);
  });

  it("refuses votes posted from a sandboxed prototype", async () => {
    const res = await fetch(`/s/${TOKEN}/vote`, {
      method: "POST",
      headers: { origin: "null", "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada", itemId: "a" }),
    });
    expect(res.status).toBe(403);
  });
});

describe("voting", () => {
  it("stores a vote and lists it for the owner only", async () => {
    const res = await vote({ name: " Ada ", itemId: "a", comment: "Calmer" });
    expect(res.status).toBe(201);
    const { voteId } = (await res.json()) as { voteId: string };
    expect(voteId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await vote({ name: "Bob", itemId: "current" })).status).toBe(201);

    expect((await fetch(`/api/votes?round=${ROUND}`)).status).toBe(401);
    const wrong = await fetch(`/api/votes?round=${ROUND}`, {
      headers: { authorization: "Bearer nope" },
    });
    expect(wrong.status).toBe(401);
    const list = await fetch(`/api/votes?round=${ROUND}`, { headers: owner });
    const { votes } = (await list.json()) as { votes: Record<string, unknown>[] };
    expect(votes).toEqual([
      { voteId, itemId: "a", name: "Ada", comment: "Calmer", at: expect.any(String) },
      { voteId: expect.any(String), itemId: "current", name: "Bob", at: expect.any(String) },
    ]);
    expect((await fetch("/api/votes?round=bad", { headers: owner })).status).toBe(400);
  });

  it("rejects bad votes", async () => {
    for (const body of [
      { name: "", itemId: "a" },
      { name: "x".repeat(41), itemId: "a" },
      { name: "Ada", itemId: "b" },
      { name: "Ada", itemId: "a", comment: "x".repeat(501) },
      "not an object",
    ])
      expect((await vote(body)).status).toBe(400);
    const cross = await fetch(`/s/${TOKEN}/vote`, {
      method: "POST",
      headers: { origin: "https://evil.test", "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada", itemId: "a" }),
    });
    expect(cross.status).toBe(403);
  });

  it("allows 50 votes per token per hour per IP", async () => {
    for (let i = 0; i < 50; i++)
      expect((await vote({ name: `G${i}`, itemId: "a" })).status).toBe(201);
    const limited = await vote({ name: "G50", itemId: "a" });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { error: string }).error).toMatch(/Too many votes/);
    // Another IP still votes, and nothing is stored about either IP but a keyed hash.
    expect((await vote({ name: "Other", itemId: "a" }, "198.51.100.1")).status).toBe(201);
    const row = await env.DB.prepare("SELECT ip_hash FROM votes LIMIT 1").first<{
      ip_hash: string;
    }>();
    expect(row?.ip_hash).toMatch(/^[0-9a-f]{32}$/);
    // An hour later the limit resets.
    await env.DB.prepare("UPDATE votes SET at = at - 3600001").run();
    expect((await vote({ name: "Later", itemId: "a" })).status).toBe(201);
  });
});

describe("expiry", () => {
  it("answers 410 on the page, the vote and the prototypes once expired", async () => {
    await putShare(TOKEN, { roundId: ROUND, expiresAt: inHours(-1), page: PAGE });
    const page = await fetch(`/s/${TOKEN}/`);
    expect(page.status).toBe(410);
    expect(await page.text()).toContain("This share link has expired.");
    expect((await vote({ name: "Ada", itemId: "a" })).status).toBe(410);
    const proto = await fetch(`/p/${TOKEN}/a/home`);
    expect(proto.status).toBe(410);
    expect(proto.headers.get("content-security-policy")).toContain("sandbox");
    // Re-sharing extends it.
    await putShare(TOKEN, { roundId: ROUND, expiresAt: inHours(1), page: PAGE });
    expect((await fetch(`/s/${TOKEN}/`)).status).toBe(200);
  });
});

describe("owner API", () => {
  it("needs the secret and a valid share body", async () => {
    const other = "a".repeat(32);
    const unauth = await fetch(`/api/shares/${other}`, { method: "PUT", body: "{}" });
    expect(unauth.status).toBe(401);
    expect(
      (await putShare(other, { roundId: "nope", expiresAt: inHours(1), page: PAGE })).status,
    ).toBe(400);
    expect((await putShare(other, { roundId: ROUND, expiresAt: "soon", page: PAGE })).status).toBe(
      400,
    );
    const badCol = { ...PAGE, columns: [{ ...PAGE.columns[0], entry: "../x" }] };
    expect(
      (await putShare(other, { roundId: ROUND, expiresAt: inHours(1), page: badCol })).status,
    ).toBe(400);
    expect((await fetch("/api/other", { headers: owner })).status).toBe(404);
  });
});
