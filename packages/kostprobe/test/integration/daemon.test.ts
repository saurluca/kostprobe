import { mkdtemp, open, readFile, stat, utimes } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon/server.ts";
import { KpError } from "../../src/errors.ts";
import { RpcReply } from "../../src/schema/http.ts";
import { daemonUrl, ensureDaemon, readLockfile } from "../../src/shim/daemon-client.ts";

let home: string;
const daemons: Daemon[] = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "kp-daemon-"));
});
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((d) => d.close()));
});

async function start(opts: Partial<Parameters<typeof startDaemon>[0]> = {}): Promise<Daemon> {
  const d = await startDaemon({ home, version: "1.0.0", ...opts });
  daemons.push(d);
  return d;
}

/** Raw request, so tests can set Host and Origin (fetch can't). */
function raw(
  d: Daemon,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<number> {
  return new Promise((ok, ko) => {
    const req = request({ host: "127.0.0.1", port: d.lock.port, path, method, headers }, (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    });
    req.on("error", ko);
    req.end();
  });
}

const auth = (d: Daemon) => ({ authorization: `Bearer ${d.lock.token}` });

async function rpc(d: Daemon, body: unknown) {
  const res = await fetch(daemonUrl(d.lock, "/rpc"), {
    method: "POST",
    headers: { ...auth(d), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, reply: RpcReply.parse(await res.json()) };
}

describe("daemon HTTP", () => {
  it("answers /health without a token", async () => {
    const d = await start();
    const res = await fetch(daemonUrl(d.lock, "/health"));
    expect(await res.json()).toEqual({ ok: true, version: "1.0.0", pid: process.pid });
  });

  it("returns 401 without the right token on /rpc, /events, /shutdown and /api/*", async () => {
    const d = await start();
    for (const [path, method] of [
      ["/rpc", "POST"],
      ["/events", "GET"],
      ["/shutdown", "POST"],
      ["/api/rounds", "GET"],
    ] as const) {
      expect(await raw(d, path, {}, method)).toBe(401);
      expect(await raw(d, path, { authorization: "Bearer wrong" }, method)).toBe(401);
    }
  });

  it("returns 403 on a foreign Host (DNS rebinding) or Origin", async () => {
    const d = await start();
    const host = `127.0.0.1:${d.lock.port}`;
    expect(await raw(d, "/health", { host: `evil.test:${d.lock.port}` })).toBe(403);
    expect(await raw(d, "/health", { host: `localhost:${d.lock.port}` })).toBe(403);
    expect(await raw(d, "/health", { host, origin: "https://evil.test" })).toBe(403);
    expect(await raw(d, "/rpc", { host, origin: "null", ...auth(d) }, "POST")).toBe(403);
    expect(await raw(d, "/health", { host, origin: `http://${host}` })).toBe(200);
  });

  it("sends no CORS headers", async () => {
    const d = await start();
    const res = await fetch(daemonUrl(d.lock, "/health"));
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("dispatches /rpc to a handler and maps errors", async () => {
    const d = await start({
      handlers: {
        get_round: (args, root) => Promise.resolve({ args, root }),
        list_rounds: () => Promise.reject(new KpError("E_NOT_FOUND", "nope", "try again")),
        cancel_round: () => Promise.reject(new Error("boom")),
      },
    });
    expect(await rpc(d, { tool: "get_round", args: { x: 1 }, projectRoot: "/p" })).toEqual({
      status: 200,
      reply: { ok: true, result: { args: { x: 1 }, root: "/p" } },
    });
    expect(await rpc(d, { tool: "list_rounds", args: {} })).toMatchObject({
      status: 404,
      reply: { ok: false, error: { code: "E_NOT_FOUND", hint: "try again" } },
    });
    expect(await rpc(d, { tool: "cancel_round", args: {} })).toMatchObject({
      status: 500,
      reply: { ok: false, error: { code: "E_DAEMON" } },
    });
    expect(await rpc(d, { tool: "start_round", args: {} })).toMatchObject({
      status: 404,
      reply: { ok: false, error: { code: "E_NOT_FOUND" } },
    });
    expect(await rpc(d, { tool: "rm_rf", args: {} })).toMatchObject({
      status: 400,
      reply: { ok: false, error: { code: "E_SCHEMA" } },
    });
  });

  it("rejects a body that isn't JSON", async () => {
    const d = await start();
    const res = await fetch(daemonUrl(d.lock, "/rpc"), {
      method: "POST",
      headers: auth(d),
      body: "{",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "E_SCHEMA" } });
  });

  it("streams broadcasts on /events", async () => {
    const d = await start();
    const res = await fetch(daemonUrl(d.lock, "/events"), { headers: auth(d) });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    // The first chunk is the ": connected" comment, so the client is registered by then.
    text += (await reader?.read())?.value ?? "";
    d.broadcast("round", { id: "r-1" });
    while (!text.includes("data:")) text += (await reader?.read())?.value ?? "";
    expect(text).toContain('event: round\ndata: {"id":"r-1"}\n\n');
    await reader?.cancel();
  });

  it("serves a 404 with the CSP sandbox on the prototype port", async () => {
    const d = await start();
    const res = await fetch(`http://127.0.0.1:${d.lock.protoPort}/p/x`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts; connect-src 'none'",
    );
  });
});

describe("daemon lockfile", () => {
  it.skipIf(process.platform === "win32")("writes daemon.json 0600 in a 0700 home", async () => {
    const d = await start();
    expect((await stat(join(home, "daemon.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(home)).mode & 0o777).toBe(0o700);
    expect(await readLockfile(home)).toEqual(d.lock);
  });

  it("refuses to start next to a healthy daemon", async () => {
    await start();
    await expect(start()).rejects.toMatchObject({ code: "E_DAEMON" });
  });

  it("removes its lockfile on close, but not a newer daemon's", async () => {
    const d = await start();
    await d.close();
    expect(await readLockfile(home)).toBeUndefined();

    const older = await start();
    const newer = { ...older.lock, token: "n".repeat(43) };
    const fh = await open(join(home, "daemon.json"), "w");
    await fh.writeFile(JSON.stringify(newer));
    await fh.close();
    await older.close();
    expect(await readLockfile(home)).toEqual(newer);
  });

  it("treats a broken lockfile as no daemon", async () => {
    const fh = await open(join(home, "daemon.json"), "w");
    await fh.writeFile("{not json");
    await fh.close();
    expect(await readLockfile(home)).toBeUndefined();
    await start();
  });
});

describe("shutdown", () => {
  it("exits once idle", async () => {
    const d = await start();
    const res = await fetch(daemonUrl(d.lock, "/shutdown"), { method: "POST", headers: auth(d) });
    expect(await res.json()).toEqual({ ok: true, deferred: false });
    await d.closed;
    expect(await readLockfile(home)).toBeUndefined();
  });

  it("defers while a round is open", async () => {
    let open = 1;
    const d = await start({ openRounds: () => open });
    const res = await fetch(daemonUrl(d.lock, "/shutdown"), { method: "POST", headers: auth(d) });
    expect(await res.json()).toEqual({ ok: true, deferred: true });
    await sleep(2600);
    expect(await readLockfile(home)).toEqual(d.lock);
    open = 0;
    await d.closed;
  });
});

describe("ensureDaemon", () => {
  const starter = (version = "1.0.0") => {
    let spawns = 0;
    return {
      get spawns() {
        return spawns;
      },
      start: () => {
        spawns++;
        void start({ version });
      },
    };
  };

  it("lets two racing shims start exactly one daemon", async () => {
    const s = starter();
    const [a, b] = await Promise.all([
      ensureDaemon({ home, version: "1.0.0", start: s.start }),
      ensureDaemon({ home, version: "1.0.0", start: s.start }),
    ]);
    expect(s.spawns).toBe(1);
    expect(a).toEqual(b);
  });

  it("starts on first run, when the home does not exist yet", async () => {
    home = join(home, "fresh"); // Inside the test's temp dir, not created yet.
    const s = starter();
    expect((await ensureDaemon({ home, version: "1.0.0", start: s.start })).port).toBeGreaterThan(
      0,
    );
    expect(s.spawns).toBe(1);
  });

  it("reuses a running daemon", async () => {
    const d = await start();
    const s = starter();
    expect(await ensureDaemon({ home, version: "1.0.0", start: s.start })).toEqual(d.lock);
    expect(s.spawns).toBe(0);
  });

  it("takes over a stale spawn lock", async () => {
    const lockPath = join(home, "daemon.lock");
    await (await open(lockPath, "w")).close();
    const old = new Date(Date.now() - 11_000);
    await utimes(lockPath, old, old);
    const s = starter();
    await ensureDaemon({ home, version: "1.0.0", start: s.start });
    expect(s.spawns).toBe(1);
    await expect(readFile(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("replaces a daemon of another version once it is idle", async () => {
    const old = await start({ version: "0.9.0" });
    const s = starter("1.0.0");
    const lock = await ensureDaemon({ home, version: "1.0.0", start: s.start });
    await old.closed;
    expect(lock.version).toBe("1.0.0");
    expect(s.spawns).toBe(1);
  });

  it("keeps using an old daemon while it has an open round", async () => {
    const old = await start({ version: "0.9.0", openRounds: () => 1 });
    const s = starter("1.0.0");
    expect(await ensureDaemon({ home, version: "1.0.0", start: s.start })).toEqual(old.lock);
    expect(s.spawns).toBe(0);
  });

  it("gives E_DAEMON with a hint when nothing starts", async () => {
    const p = ensureDaemon({ home, version: "1.0.0", start: () => {}, timeoutMs: 300 });
    await expect(p).rejects.toMatchObject({ code: "E_DAEMON", hint: /kostprobe doctor/ });
  });
});
