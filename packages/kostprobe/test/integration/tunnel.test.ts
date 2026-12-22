import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon/server.ts";
import { ensureCloudflared, findCloudflared, openTunnel } from "../../src/daemon/tunnel.ts";

let dir: string;
const daemons: Daemon[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kp-tunnel-"));
});
afterEach(async () => {
  await Promise.all(daemons.splice(0).map((d) => d.close()));
});

/** A fake cloudflared: a shell script that prints `stderr` and then sleeps or exits. */
async function fake(stderr: string, then: "sleep" | "exit"): Promise<string> {
  const p = join(dir, "cloudflared");
  const body = then === "sleep" ? "exec sleep 30" : "exit 3";
  await writeFile(p, `#!/bin/sh\nprintf '%s\\n' '${stderr}' >&2\n${body}\n`);
  await chmod(p, 0o755);
  return p;
}

const yes = { reachable: async () => true, settleMs: 0, retryMs: 10 };
const UP =
  "INF |  https://abc-def-ghi.trycloudflare.com  |\nINF Registered tunnel connection connIndex=0";

describe.skipIf(process.platform === "win32")("openTunnel", () => {
  it("resolves with the URL once a connection is registered, and close() stops it", async () => {
    const t = await openTunnel(await fake(UP, "sleep"), 1234, yes);
    expect(t.url).toBe("https://abc-def-ghi.trycloudflare.com");
    t.close();
  });

  it("fails with E_TUNNEL when cloudflared exits first", async () => {
    await expect(openTunnel(await fake("ERR no network", "exit"), 1234, yes)).rejects.toMatchObject(
      {
        code: "E_TUNNEL",
        message: expect.stringContaining("no network"),
      },
    );
  });

  it("fails with E_TUNNEL when no URL appears in time", async () => {
    await expect(
      openTunnel(await fake("INF starting", "sleep"), 1234, { ...yes, timeoutMs: 300 }),
    ).rejects.toMatchObject({ code: "E_TUNNEL" });
  });

  it("waits until the URL answers, and gives up at the deadline", async () => {
    let calls = 0;
    const later = { reachable: async () => ++calls > 1, settleMs: 0, retryMs: 10 };
    const t = await openTunnel(await fake(UP, "sleep"), 1234, later);
    t.close();
    expect(calls).toBe(2);
    const never = { reachable: async () => false, settleMs: 0, retryMs: 10, timeoutMs: 500 };
    await expect(openTunnel(await fake(UP, "sleep"), 1234, never)).rejects.toMatchObject({
      code: "E_TUNNEL",
    });
  });

  it("finds cloudflared on KOSTPROBE_CLOUDFLARED, PATH, then <home>/bin", async () => {
    const bin = await fake(UP, "exit");
    expect(findCloudflared("/nowhere", { KOSTPROBE_CLOUDFLARED: "/x/cf" })).toBe("/x/cf");
    expect(findCloudflared("/nowhere", { PATH: dir })).toBe(bin);
    expect(findCloudflared(join(dir, ".."), { PATH: "" })).toBeUndefined();
  });

  it("rejects a download whose checksum doesn't match", async () => {
    if (!["linux-x64", "linux-arm64"].includes(`${process.platform}-${process.arch}`)) return;
    const prev = process.env.PATH;
    process.env.PATH = "";
    try {
      const evil = async () => new Response("not cloudflared");
      await expect(ensureCloudflared(dir, evil)).rejects.toMatchObject({ code: "E_TUNNEL" });
    } finally {
      process.env.PATH = prev;
    }
  });
});

function status(port: number, headers: Record<string, string>, path = "/"): Promise<number> {
  return new Promise((ok, ko) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    });
    req.on("error", ko);
    req.end();
  });
}

describe("daemon in tunnel mode", () => {
  async function start(): Promise<Daemon> {
    const names = ["ui-host", "proto-host"];
    const closed: string[] = [];
    const d = await startDaemon({
      home: dir,
      version: "1.0.0",
      tunnel: async () => {
        const name = names.shift() as string;
        return { url: `https://${name}.trycloudflare.com`, close: () => closed.push(name) };
      },
    });
    daemons.push(d);
    return d;
  }

  it("hands out tunnel URLs, but local ones for our own browser", async () => {
    const d = await start();
    expect(await d.publicUrl()).toBe("https://ui-host.trycloudflare.com");
    expect(d.prototypeUrl("abcdefabcdef", "current", "home")).toMatch(
      /^https:\/\/proto-host\.trycloudflare\.com\/p\/abcdefabcdef\/current\/[\w-]{22}\/home$/,
    );
    expect(d.prototypeUrl("abcdefabcdef", "current", "home", true)).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${d.lock.protoPort}/`),
    );
  });

  it("accepts exactly the tunnel host with its own origin", async () => {
    const d = await start();
    await d.publicUrl();
    const { port } = d.lock;
    const auth = { authorization: `Bearer ${d.lock.token}` };
    const host = "ui-host.trycloudflare.com";
    expect(await status(port, { host }, "/health")).toBe(200);
    expect(await status(port, { host, origin: `https://${host}` }, "/health")).toBe(200);
    expect(await status(port, { host, origin: `http://127.0.0.1:${port}` }, "/health")).toBe(403);
    expect(await status(port, { host: "evil.trycloudflare.com" }, "/health")).toBe(403);
    expect(await status(port, { host: "proto-host.trycloudflare.com" }, "/health")).toBe(403);
    expect(await status(port, { host: `127.0.0.1:${port}` }, "/health")).toBe(200);
    // The API still needs the token through the tunnel.
    expect(await status(port, { host }, "/api/rounds")).toBe(401);
    expect(await status(port, { host, ...auth }, "/events")).toBe(200);
  });

  it("lets the prototype port answer only its own tunnel host", async () => {
    const d = await start();
    await d.publicUrl();
    const p = d.lock.protoPort;
    expect(await status(p, { host: "proto-host.trycloudflare.com" }, "/_kp/alpine.js")).toBe(200);
    expect(await status(p, { host: "ui-host.trycloudflare.com" }, "/_kp/alpine.js")).toBe(403);
  });

  it("reports a failed tunnel from publicUrl() and keeps serving locally", async () => {
    const d = await startDaemon({
      home: dir,
      version: "1.0.0",
      tunnel: () => Promise.reject(new Error("boom")),
    });
    daemons.push(d);
    await expect(d.publicUrl()).rejects.toThrow("boom");
    expect(await status(d.lock.port, { host: `127.0.0.1:${d.lock.port}` }, "/health")).toBe(200);
  });
});
