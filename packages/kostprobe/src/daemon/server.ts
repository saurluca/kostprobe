import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, realpath, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { KpError } from "../errors.ts";
import { SCHEMA_VERSION } from "../schema/common.ts";
import type { Lockfile } from "../schema/files.ts";
import { type Health, RpcRequest } from "../schema/http.ts";
import { parse } from "../schema/parse.ts";
import type { tools } from "../schema/tools.ts";
import { lockfilePath, probe, readLockfile } from "../shim/daemon-client.ts";
import { loadAdapter } from "../tailwind/load.ts";
import type { Tailwind } from "../tailwind/v4.ts";
import { readJson, writeAtomic } from "./files.ts";
import { protoHandler, viewKey } from "./proto.ts";
import type { Tunnel } from "./tunnel.ts";
import { serveUi } from "./ui.ts";

const MAX_BODY_BYTES = 32 * 1024 * 1024; // Rounds carry base64 assets.
const IDLE_BEFORE_EXIT_MS = 2000;
const SSE_KEEPALIVE_MS = 15_000;

type ToolName = keyof typeof tools;
export type ToolHandler = (args: unknown, projectRoot: string | undefined) => Promise<unknown>;

export interface DaemonOptions {
  home: string;
  version: string;
  /** Tool implementations for `/rpc`. Tools without one answer `E_NOT_FOUND`. */
  handlers?: Partial<Record<ToolName, ToolHandler>>;
  /** Open rounds across projects; a restart waits until this is 0. */
  openRounds?: () => number;
  /**
   * Authenticated `/api/*` routes (spec §4). Returns the JSON reply, or undefined if the route
   * isn't one of its own. Throw a `KpError` to answer an error.
   */
  api?: (req: ApiRequest) => Promise<unknown>;
  /**
   * Tunnel mode: open a public tunnel to a local port (spec §4). The daemon opens one for the UI
   * port and one for the prototype port after it has started, and closes them on exit.
   */
  tunnel?: (port: number) => Promise<Tunnel>;
}

export interface ApiRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  /** The parsed JSON body (at most 32 MB). */
  body: () => Promise<unknown>;
}

export interface Daemon {
  lock: Lockfile;
  /** Send an SSE event to every connected UI (spec §4 `/events`). */
  broadcast: (event: string, data: unknown) => void;
  /** Resolves once the daemon has stopped, for whatever reason. */
  closed: Promise<void>;
  close: () => Promise<void>;
  /** Make a project's prototypes servable; returns its `projectId` (spec §4, in memory only). */
  registerProject: (root: string) => Promise<string>;
  /**
   * Base URL the owner opens (`http://127.0.0.1:<port>`, or the tunnel in tunnel mode). Waits for
   * the tunnel; throws `E_TUNNEL` if it failed.
   */
  publicUrl: () => Promise<string>;
  /**
   * URL of a rendered screen on the prototype port; through the tunnel once it is up, unless
   * `local` (our own headless browser).
   */
  prototypeUrl: (projectId: string, context: string, screenId: string, local?: boolean) => string;
  /** Registered projects, `projectId` → real root. */
  projects: ReadonlyMap<string, string>;
  /** The project's Tailwind CSS for the given HTML (cached compiler per project). */
  css: (projectRoot: string, html: readonly string[]) => Promise<string>;
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
};

const fail = (res: ServerResponse, status: number, err: KpError): void =>
  json(res, status, { ok: false, error: err.toJSON() });

const STATUS: Partial<Record<KpError["code"], number>> = {
  E_NOT_FOUND: 404,
  E_ROUND_STATE: 409,
  E_DAEMON: 500,
};

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY_BYTES)
      throw new KpError("E_SCHEMA", "Request body too large", "Send at most 32 MB per call.");
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new KpError("E_SCHEMA", "Request body is not JSON", "Send a JSON body.");
  }
}

function listen(server: Server): Promise<number> {
  return new Promise((ok, ko) => {
    server.once("error", ko);
    // 127.0.0.1 only, never 0.0.0.0 or localhost (engineering.md §6.1–2).
    server.listen(0, "127.0.0.1", () => ok((server.address() as AddressInfo).port));
  });
}

/**
 * Start the per-user daemon and publish its lockfile. Throws `E_DAEMON` if a healthy daemon
 * already owns the lockfile.
 */
export async function startDaemon(opts: DaemonOptions): Promise<Daemon> {
  await mkdir(opts.home, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(opts.home, 0o700);
  const existing = await readLockfile(opts.home);
  if (existing && (await probe(existing)))
    throw new KpError(
      "E_DAEMON",
      `A kostprobe daemon is already running (pid ${existing.pid}).`,
      "Use the running daemon, or stop it first.",
    );

  const token = randomBytes(32).toString("base64url");
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  const sse = new Set<ServerResponse>();
  const openRounds = opts.openRounds ?? (() => 0);
  let lastRequestAt = Date.now();
  let inFlight = 0;
  let shutdownRequested = false;
  let port = 0;
  let protoPort = 0;
  // Tunnel mode: public origins once both tunnels are up.
  let pub: { ui: string; proto: string } | undefined;
  const hostOf = (origin: string | undefined): string | undefined => origin && new URL(origin).host;

  const authorized = (req: IncomingMessage): boolean => {
    const got = Buffer.from(req.headers.authorization ?? "");
    return got.length === expectedAuth.length && timingSafeEqual(got, expectedAuth);
  };

  const idle = (): boolean =>
    inFlight === 0 && openRounds() === 0 && Date.now() - lastRequestAt > IDLE_BEFORE_EXIT_MS;

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // DNS-rebinding and cross-site guards (engineering.md §6.2–3). No CORS headers, ever.
    // Tunnel mode also accepts exactly the tunnel's host, with its own origin.
    const local = `http://127.0.0.1:${port}`;
    const origin = pub && req.headers.host === hostOf(pub.ui) ? pub.ui : local;
    if (req.headers.host !== hostOf(origin)) return json(res, 403, { ok: false });
    if (req.headers.origin !== undefined && req.headers.origin !== origin)
      return json(res, 403, { ok: false });

    const url = new URL(req.url ?? "/", origin);
    const path = url.pathname;
    const needsToken = path === "/rpc" || path === "/events" || path === "/shutdown";
    if ((needsToken || path.startsWith("/api/")) && !authorized(req))
      return json(res, 401, { ok: false });

    if (req.method === "GET" && path === "/health") {
      const h: Health = { ok: true, version: opts.version, pid: process.pid };
      return json(res, 200, h);
    }
    if (req.method === "POST" && path === "/rpc") {
      const call = parse(RpcRequest, await readBody(req), "rpc request");
      const handler = opts.handlers?.[call.tool];
      if (!handler)
        throw new KpError(
          "E_NOT_FOUND",
          `This daemon (v${opts.version}) has no tool ${call.tool}.`,
          "Update kostprobe; the shim restarts the daemon on a version change.",
        );
      return json(res, 200, { ok: true, result: await handler(call.args, call.projectRoot) });
    }
    if (req.method === "POST" && path === "/shutdown") {
      shutdownRequested = true;
      // This request itself doesn't count as activity.
      const deferred = inFlight > 1 || openRounds() > 0;
      return json(res, 200, { ok: true, deferred });
    }
    if (req.method === "GET" && path === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.write(": connected\n\n");
      sse.add(res);
      res.on("close", () => sse.delete(res));
      return;
    }
    if (path.startsWith("/api/") && opts.api) {
      const method = req.method ?? "GET";
      const reply = await opts.api({
        method,
        path,
        query: url.searchParams,
        body: () => readBody(req),
      });
      if (reply !== undefined) return json(res, 200, reply);
    }
    const frames = [`http://127.0.0.1:${protoPort}`, ...(pub ? [pub.proto] : [])].join(" ");
    if (req.method === "GET" && (await serveUi(res, path, frames))) return;
    return json(res, 404, { ok: false });
  }

  const server = createServer((req, res) => {
    const counts = req.url !== "/health" && req.url !== "/shutdown";
    if (counts) lastRequestAt = Date.now();
    inFlight++;
    res.on("close", () => {
      inFlight--;
      if (counts) lastRequestAt = Date.now();
    });
    route(req, res).catch((e: unknown) => {
      const err =
        e instanceof KpError
          ? e
          : new KpError("E_DAEMON", "Internal daemon error", "See ~/.kostprobe/daemon.log.");
      if (!(e instanceof KpError)) console.error(e);
      if (res.headersSent) res.destroy();
      else fail(res, STATUS[err.code] ?? 400, err);
    });
  });
  // Prototypes get their own origin (engineering.md §6.5).
  const projects = new Map<string, string>();
  const tailwinds = new Map<string, Promise<Tailwind>>();
  async function css(root: string, html: readonly string[]): Promise<string> {
    const config = await readJson(join(root, "kostprobe", "config.json"), "config");
    const key = `${root}\0${JSON.stringify([config.css, config.tailwind, config.fonts])}`;
    let tw = tailwinds.get(key);
    if (!tw) {
      tw = loadAdapter(root, config);
      tailwinds.set(key, tw);
      tw.catch(() => tailwinds.delete(key)); // Retry after the user installs Tailwind.
    }
    return (await tw).compile(html);
  }
  const handleProto = protoHandler({
    secret: token,
    projectRoot: (id) => projects.get(id),
    css,
    publicHost: () => hostOf(pub?.proto),
  });
  const proto = createServer((req, res) => {
    handleProto(req, res, protoPort).catch((e: unknown) => {
      console.error(e);
      if (res.headersSent) res.destroy();
      else res.writeHead(500, { "x-content-type-options": "nosniff" }).end();
    });
  });

  port = await listen(server);
  protoPort = await listen(proto);
  const lock: Lockfile = {
    schemaVersion: SCHEMA_VERSION,
    port,
    protoPort,
    pid: process.pid,
    token,
    version: opts.version,
    startedAt: new Date().toISOString(),
  };
  await writeAtomic(lockfilePath(opts.home), `${JSON.stringify(lock, null, 2)}\n`, 0o600);

  // Started after the lockfile, so the shim isn't kept waiting; start_round waits instead.
  const tunnels: Tunnel[] = [];
  const tunnelUp = opts.tunnel
    ? Promise.all([opts.tunnel(port), opts.tunnel(protoPort)]).then(
        ([ui, pr]) => {
          tunnels.push(ui, pr);
          if (closing) for (const t of tunnels) t.close();
          else pub = { ui: ui.url, proto: pr.url };
        },
        (e: unknown) => {
          console.error(e);
          throw e;
        },
      )
    : Promise.resolve();
  tunnelUp.catch(() => {}); // Reported to whoever calls publicUrl().

  const keepalive = setInterval(() => {
    for (const r of sse) r.write(": keepalive\n\n");
  }, SSE_KEEPALIVE_MS);
  const exitCheck = setInterval(() => {
    if (shutdownRequested && idle()) void close();
  }, 250);
  keepalive.unref();
  exitCheck.unref();

  const { promise: closed, resolve: resolveClosed } = Promise.withResolvers<void>();
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    closing ??= (async () => {
      clearInterval(keepalive);
      clearInterval(exitCheck);
      for (const t of tunnels) t.close();
      // Remove the lockfile only if it's still ours; a newer daemon may own it by now.
      if ((await readLockfile(opts.home))?.token === token)
        await rm(lockfilePath(opts.home), { force: true });
      for (const s of [server, proto]) {
        s.closeAllConnections();
        await new Promise<void>((r) => s.close(() => r()));
      }
      resolveClosed();
    })();
    return closing;
  }

  return {
    lock,
    closed,
    close,
    projects,
    css,
    async registerProject(root) {
      const real = await realpath(root);
      const id = createHash("sha256").update(real).digest("hex").slice(0, 12);
      projects.set(id, real);
      return id;
    },
    async publicUrl() {
      await tunnelUp;
      return pub?.ui ?? `http://127.0.0.1:${port}`;
    },
    prototypeUrl(projectId, context, screenId, local = false) {
      const key = viewKey(token, projectId, context);
      const base = (!local && pub?.proto) || `http://127.0.0.1:${protoPort}`;
      return `${base}/p/${projectId}/${context}/${key}/${screenId}`;
    },
    broadcast(event, data) {
      const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const r of sse) r.write(msg);
    },
  };
}
