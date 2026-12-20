import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveUi } from "../src/daemon/ui.ts";

let server: Server;
let base: string;
let missing: string;
const PROTO = "http://127.0.0.1:4321";

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "kp-ui-"));
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "index.html"), "<!doctype html><p>ui</p>");
  await writeFile(join(dir, "assets", "index-Ab_1.js"), "export {}");
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const d = path.startsWith("/none") ? join(dir, "nope/") : `${dir}/`;
    void serveUi(res, path.replace(/^\/none/, "") || "/", PROTO, d).then((hit) => {
      if (!hit) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  missing = `${base}/none`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("serveUi", () => {
  it("serves index.html for every UI route (SPA fallback) with a strict CSP", async () => {
    for (const p of ["/", "/taste", "/r/abc123def456/r-20261220-k3f7qa"]) {
      const res = await fetch(base + p);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("<p>ui</p>");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain(`frame-src ${PROTO}`);
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
    }
  });

  it("serves hashed assets with their type and refuses anything else", async () => {
    const js = await fetch(`${base}/assets/index-Ab_1.js`);
    expect(js.headers.get("content-type")).toContain("text/javascript");
    expect((await fetch(`${base}/assets/nope-1.js`)).status).toBe(404);
    expect((await fetch(`${base}/assets/..%2Findex.html`)).status).toBe(418);
    expect((await fetch(`${base}/assets/x.exe`)).status).toBe(404);
    expect((await fetch(`${base}/api/rounds`)).status).toBe(418);
    expect((await fetch(`${base}/r/a`)).status).toBe(418);
  });

  it("says how to build the UI when it is missing", async () => {
    const res = await fetch(`${missing}/`);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("bun run build");
  });
});
