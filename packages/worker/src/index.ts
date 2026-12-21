// The share Worker (spec §7). One hostname (`kostprobe.<subdomain>.workers.dev`) serves the vote page,
// the owner API and, under /p/, the uploaded prototypes. Prototype responses carry `CSP: sandbox
// allow-scripts` without allow-same-origin, so the browser runs them in an opaque origin: they can't
// read this origin's storage, and the vote endpoint refuses their `Origin: null`.
// It has no dependencies, so the kostprobe package can bundle and deploy it as one module.
import { VOTE_CSS, VOTE_JS } from "./page.ts";
import { renderGone, renderVotePage } from "./render.ts";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Owner secret for `/api/*`; the daemon sends it as a bearer token (set by `kostprobe connect`). */
  OWNER_SECRET: string;
}

// `kostprobe connect` only creates the D1 database, so the Worker creates its tables itself.
// Changing a table needs a new, additive statement here (D1 has no migration runner on this path).
const SCHEMA = [
  // One row per share link; `page` is the vote page's JSON. Prototype files are static assets under /<token>/.
  "CREATE TABLE IF NOT EXISTS shares (token TEXT PRIMARY KEY, round_id TEXT NOT NULL, expires_at INTEGER NOT NULL, page TEXT NOT NULL)",
  // `ip_hash` is a keyed hash of the voter's IP, only used for the rate limit. Times are ms since epoch.
  "CREATE TABLE IF NOT EXISTS votes (vote_id TEXT PRIMARY KEY, token TEXT NOT NULL, round_id TEXT NOT NULL, item_id TEXT NOT NULL, name TEXT NOT NULL, comment TEXT, ip_hash TEXT NOT NULL, at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS votes_round ON votes (round_id, at)",
  "CREATE INDEX IF NOT EXISTS votes_limit ON votes (token, ip_hash, at)",
];
let ready: Promise<unknown> | undefined;
/** Create the tables once per isolate; a failure is retried on the next request. */
function ensureSchema(db: D1Database): Promise<unknown> {
  ready ??= db.batch(SCHEMA.map((q) => db.prepare(q))).catch((e: unknown) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

export interface Page {
  title: string;
  brief: string;
  viewport: { width: number; height: number };
  columns: { id: string; label: string; bet: string; entry: string; recommended?: boolean }[];
}

interface Share {
  token: string;
  roundId: string;
  expiresAt: number;
  page: Page;
}

const TOKEN = "[0-9a-f]{32}"; // 128 bits
const VOTES_PER_HOUR = 50;
const HOUR_MS = 3_600_000;
const ITEM = /^(current|[abc])$/;
const ROUND = /^r-\d{8}-[a-z2-7]{6}$/;
const SCREEN = /^[a-z0-9-]+$/;
const ASSET = /^assets\/[\w./-]+$/;

const BASE = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
// Prototype JS may run but can't reach the network or any origin's storage (engineering.md §6.5).
const SANDBOX = "sandbox allow-scripts; connect-src 'none'";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
const text = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { ...BASE, "content-type": "text/plain; charset=utf-8", ...headers },
  });

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compare the bearer token with the owner secret in constant time. */
async function isOwner(req: Request, env: Env): Promise<boolean> {
  if (!env.OWNER_SECRET) return false;
  const enc = new TextEncoder();
  // Hash both sides first: timingSafeEqual needs equal lengths.
  const [a, b] = await Promise.all(
    [req.headers.get("authorization") ?? "", `Bearer ${env.OWNER_SECRET}`].map((s) =>
      crypto.subtle.digest("SHA-256", enc.encode(s)),
    ),
  );
  return crypto.subtle.timingSafeEqual(a as ArrayBuffer, b as ArrayBuffer);
}

async function loadShare(env: Env, token: string): Promise<Share | undefined> {
  const row = await env.DB.prepare(
    "SELECT token, round_id, expires_at, page FROM shares WHERE token = ?",
  )
    .bind(token)
    .first<{ token: string; round_id: string; expires_at: number; page: string }>();
  if (!row) return undefined;
  return {
    token: row.token,
    roundId: row.round_id,
    expiresAt: row.expires_at,
    page: JSON.parse(row.page) as Page,
  };
}

/** 404 for an unknown share, 410 once it has expired (spec §7). */
async function liveShare(env: Env, token: string): Promise<Share | Response> {
  const share = await loadShare(env, token);
  if (!share) return text(404, "Not found");
  if (share.expiresAt <= Date.now()) return text(410, "This share link has expired.");
  return share;
}

const str = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max ? v.trim() : undefined;

function parsePage(v: unknown): Page | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const p = v as Record<string, unknown>;
  const vp = p.viewport as Record<string, unknown> | undefined;
  const cols = p.columns;
  const title = str(p.title, 80);
  const brief = str(p.brief, 400);
  if (!title || !brief || !Array.isArray(cols) || cols.length < 1 || cols.length > 4)
    return undefined;
  const width = vp?.width;
  const height = vp?.height;
  if (typeof width !== "number" || typeof height !== "number" || width <= 0 || height <= 0)
    return undefined;
  const columns: Page["columns"] = [];
  for (const c of cols as Record<string, unknown>[]) {
    const id = typeof c.id === "string" && ITEM.test(c.id) ? c.id : undefined;
    const entry = typeof c.entry === "string" && SCREEN.test(c.entry) ? c.entry : undefined;
    const label = str(c.label, 40);
    const bet = str(c.bet, 160);
    if (!id || !entry || !label || !bet) return undefined;
    columns.push({ id, label, bet, entry, ...(c.recommended === true && { recommended: true }) });
  }
  return { title, brief, viewport: { width, height }, columns };
}

/** `PUT /api/shares/<token>`: the daemon registers or extends a share after uploading it. */
async function putShare(req: Request, env: Env, token: string): Promise<Response> {
  const body = (await req.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  const roundId = typeof body?.roundId === "string" && ROUND.test(body.roundId) ? body.roundId : "";
  const expiresAt = typeof body?.expiresAt === "string" ? Date.parse(body.expiresAt) : Number.NaN;
  const page = parsePage(body?.page);
  if (!roundId || Number.isNaN(expiresAt) || !page) return json(400, { ok: false });
  await env.DB.prepare(
    "INSERT INTO shares (token, round_id, expires_at, page) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (token) DO UPDATE SET round_id = excluded.round_id, " +
      "expires_at = excluded.expires_at, page = excluded.page",
  )
    .bind(token, roundId, expiresAt, JSON.stringify(page))
    .run();
  return json(200, { ok: true });
}

/** `GET /api/votes?round=<id>`: every vote on the round's shares, oldest first. */
async function listVotes(env: Env, round: string | null): Promise<Response> {
  if (!round || !ROUND.test(round)) return json(400, { ok: false });
  const { results } = await env.DB.prepare(
    "SELECT vote_id, item_id, name, comment, at FROM votes WHERE round_id = ? ORDER BY at, vote_id",
  )
    .bind(round)
    .all<{ vote_id: string; item_id: string; name: string; comment: string | null; at: number }>();
  return json(200, {
    votes: results.map((v) => ({
      voteId: v.vote_id,
      itemId: v.item_id,
      name: v.name,
      ...(v.comment !== null && { comment: v.comment }),
      at: new Date(v.at).toISOString(),
    })),
  });
}

/** `POST /s/<token>/vote` with `{ name ≤ 40, itemId, comment ≤ 500 }`. */
async function vote(req: Request, env: Env, share: Share): Promise<Response> {
  // No cookies, so no CSRF; still, only the vote page itself may post.
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== new URL(req.url).origin) return json(403, { ok: false });
  const body = (await req.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  const name = str(body?.name, 40);
  const itemId = body?.itemId;
  const comment =
    body?.comment === undefined || body.comment === "" ? null : str(body.comment, 500);
  const valid = typeof itemId === "string" && share.page.columns.some((c) => c.id === itemId);
  if (!name || !valid || comment === undefined)
    return json(400, {
      ok: false,
      error: "Give your name (≤ 40 characters), pick an option, and keep the comment ≤ 500.",
    });

  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  // Keyed, so the stored hash can't be reversed by hashing every IPv4 address.
  const ipHash = (await sha256(`${env.OWNER_SECRET}\0${ip}`)).slice(0, 32);
  const now = Date.now();
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM votes WHERE token = ? AND ip_hash = ? AND at > ?",
  )
    .bind(share.token, ipHash, now - HOUR_MS)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= VOTES_PER_HOUR)
    return json(429, { ok: false, error: "Too many votes from here. Try again in an hour." });

  const voteId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO votes (vote_id, token, round_id, item_id, name, comment, ip_hash, at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(voteId, share.token, share.roundId, itemId, name, comment, ipHash, now)
    .run();
  return json(201, { ok: true, voteId });
}

const VOTE_PAGE = new RegExp(`^/s/(${TOKEN})(/|/vote)?$`);
const PROTO_FILE = new RegExp(`^/p/(${TOKEN})/(current|[abc])/(.+)$`);

async function votes(req: Request, env: Env, url: URL): Promise<Response> {
  const { pathname: path } = url;
  if (req.method === "GET" && path === "/_kp/vote.js")
    return text(200, VOTE_JS, { "content-type": "text/javascript; charset=utf-8" });
  if (req.method === "GET" && path === "/_kp/vote.css")
    return text(200, VOTE_CSS, { "content-type": "text/css; charset=utf-8" });

  if (path === "/api/votes" || path.startsWith("/api/shares/")) {
    if (!(await isOwner(req, env))) return json(401, { ok: false });
    if (req.method === "GET" && path === "/api/votes")
      return listVotes(env, url.searchParams.get("round"));
    const m = new RegExp(`^/api/shares/(${TOKEN})$`).exec(path);
    if (req.method === "PUT" && m) return putShare(req, env, m[1] as string);
    return json(404, { ok: false });
  }

  const m = VOTE_PAGE.exec(path);
  if (!m) return text(404, "Not found");
  const [, token = "", rest] = m;
  if (rest === undefined && req.method === "GET")
    return new Response(null, { status: 308, headers: { ...BASE, location: `${path}/` } });
  const share = await liveShare(env, token);
  if (share instanceof Response)
    return share.status === 410 && req.method === "GET"
      ? new Response(renderGone(), {
          status: 410,
          headers: { ...BASE, "content-type": "text/html; charset=utf-8" },
        })
      : share;
  if (rest === "/vote" && req.method === "POST") return vote(req, env, share);
  if (rest !== "/" || req.method !== "GET") return text(405, "Method not allowed");
  return new Response(renderVotePage(share.page, `/p/${token}`, share.expiresAt), {
    headers: {
      ...BASE,
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "connect-src 'self'",
        "frame-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
    },
  });
}

async function prototype(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method !== "GET") return text(405, "Method not allowed");
  const headers = { ...BASE, "content-security-policy": SANDBOX };
  let asset: string;
  if (url.pathname === "/_kp/alpine.js") asset = "/_kp/alpine.js";
  else {
    const m = PROTO_FILE.exec(url.pathname);
    if (!m) return text(404, "Not found", headers);
    const [, token = "", context, rest = ""] = m;
    const share = await liveShare(env, token);
    if (share instanceof Response) return text(share.status, await share.text(), headers);
    if (ASSET.test(rest) && !rest.split("/").includes("..")) asset = `/${token}/${context}/${rest}`;
    else if (SCREEN.test(rest)) asset = `/${token}/${context}/screens/${rest}.html`;
    else return text(404, "Not found", headers);
  }
  const res = await env.ASSETS.fetch(new URL(asset, url.origin));
  if (!res.ok) return text(404, "Not found", headers);
  return new Response(res.body, {
    headers: {
      ...headers,
      "content-type": res.headers.get("content-type") ?? "application/octet-stream",
      // Shares expire; don't let caches outlive them.
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    await ensureSchema(env.DB);
    return url.pathname.startsWith("/p/") || url.pathname === "/_kp/alpine.js"
      ? prototype(req, env, url)
      : votes(req, env, url);
  },
} satisfies ExportedHandler<Env>;
