import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../../src/daemon/server.ts";
import { linkNodeModules } from "../helpers/link.ts";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");
let d: Daemon;
let root: string;
let pid: string;

async function put(rel: string, body: string): Promise<void> {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), body);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kp-proto-"));
  await linkNodeModules(join(FIXTURES, "tw4-latest/node_modules"), root);
  await put("src/app.css", '@import "tailwindcss";\n@theme { --color-brand: #1e3a8a; }\n');
  await put(
    "kostprobe/config.json",
    JSON.stringify({
      schemaVersion: 1,
      css: { css: "src/app.css" },
      tailwind: "auto",
      viewport: { width: 390, height: 844 },
      bootstrap: "grow",
    }),
  );
  await put(
    "kostprobe/twin/screens/home.html",
    '<h1 class="text-brand">Hi</h1><a href="kp:screen/next">Next</a><img src="assets/logo.svg">',
  );
  await put("kostprobe/twin/screens/bad.html", "<script>alert(1)</script>");
  await put("kostprobe/twin/assets/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>');
  d = await startDaemon({ home: await mkdtemp(join(tmpdir(), "kp-home-")), version: "1.0.0" });
  pid = await d.registerProject(root);
});
afterAll(() => d.close());

const get = (url: string) => fetch(url);

describe("prototype port", () => {
  it("renders a screen with the project's CSS behind the CSP sandbox", async () => {
    const res = await get(d.prototypeUrl(pid, "current", "home"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts; connect-src 'none'",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await res.text();
    expect(html).toMatch(/\.text-brand\s*\{/);
    expect(html).toContain('<a href="next">');
    expect(html).toContain('<script src="/_kp/alpine.js" defer');
  });

  it("serves assets and Alpine with their types", async () => {
    const asset = await get(d.prototypeUrl(pid, "current", "assets/logo.svg"));
    expect(asset.headers.get("content-type")).toBe("image/svg+xml");
    const alpine = await get(`http://127.0.0.1:${d.lock.protoPort}/_kp/alpine.js`);
    expect(alpine.status).toBe(200);
    expect(await alpine.text()).toContain("Alpine");
  });

  it("returns 404 for a wrong key, unknown project, context, screen or asset", async () => {
    const url = d.prototypeUrl(pid, "current", "home");
    for (const u of [
      url.replace(/\/[\w-]{22}\//, `/${"A".repeat(22)}/`),
      d.prototypeUrl("000000000000", "current", "home"),
      d.prototypeUrl(pid, "v1", "home"),
      d.prototypeUrl(pid, "current", "missing"),
      d.prototypeUrl(pid, "current", "assets/missing.png"),
    ])
      expect((await get(u)).status, u).toBe(404);
  });

  it("serves a round branch over the twin", async () => {
    const branch = "kostprobe/rounds/r-20261220-aaaaaa/branches/a";
    await put(
      `${branch}/screens/home.html`,
      '<h1 class="p-6">Branch</h1><img src="assets/logo.svg">',
    );
    await put(`${branch}/screens/next.html`, "<p>New in the branch</p>");
    const ctx = "r-20261220-aaaaaa:a";
    expect(await (await get(d.prototypeUrl(pid, ctx, "home"))).text()).toContain("Branch");
    expect(await (await get(d.prototypeUrl(pid, ctx, "next"))).text()).toContain("New in");
    // Files the branch doesn't change come from the twin.
    expect((await get(d.prototypeUrl(pid, ctx, "assets/logo.svg"))).status).toBe(200);
    expect(await (await get(d.prototypeUrl(pid, "current", "home"))).text()).not.toContain(
      "Branch",
    );
    // A branch that doesn't exist on disk is just the twin.
    const other = await get(d.prototypeUrl(pid, "r-20261220-bbbbbb:b", "home"));
    expect(await other.text()).toContain("Hi");
    for (const bad of ["r-20261220-aaaaaa:d", "r-x:a", "r-20261220-aaaaaa"])
      expect((await get(d.prototypeUrl(pid, bad, "home"))).status, bad).toBe(404);
  });

  it("explains render errors in the response", async () => {
    const res = await get(d.prototypeUrl(pid, "current", "bad"));
    expect(res.status).toBe(422);
    expect(await res.text()).toMatch(/^E_SCRIPT/);
  });

  it("blocks path escapes and disallowed asset types", async () => {
    const base = d.prototypeUrl(pid, "current", "");
    expect((await get(`${base}assets/%2e%2e/%2e%2e/config.json`)).status).not.toBe(200);
    expect((await get(`${base}assets/x.json`)).status).toBe(422);
  });

  it("returns 403 on a foreign Host", async () => {
    const status = await new Promise<number>((ok, ko) => {
      const url = new URL(d.prototypeUrl(pid, "current", "home"));
      request(
        { host: "127.0.0.1", port: url.port, path: url.pathname, headers: { host: "evil.test" } },
        (r) => {
          r.resume();
          ok(r.statusCode ?? 0);
        },
      )
        .on("error", ko)
        .end();
    });
    expect(status).toBe(403);
  });
});
