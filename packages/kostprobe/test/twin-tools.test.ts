import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJsonl } from "../src/daemon/files.ts";
import { tools } from "../src/schema/tools.ts";
import { type Harness, harness } from "./helpers/mcp.ts";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => h.close());

const HOME = `<meta name="kp-screen" content='{"name":"Home","route":"/","tags":["start"]}'>
<h1 class="p-4">Hi</h1><a href="kp:screen/settings">Settings</a>`;
const SETTINGS = '<kp-block name="row" label="Wifi"></kp-block>';
const ROW = '<div class="p-[13px]">{{label}}</div>';

function errorOf(r: Awaited<ReturnType<Harness["call"]>>) {
  expect(r.isError).toBe(true);
  return r.structuredContent as { code: string; message: string; hint: string };
}

describe("twin_write and twin_read", () => {
  it("writes two screens and a block, then reads them back", async () => {
    const w = await h.call("twin_write", {
      files: [
        { path: "screens/home.html", html: HOME },
        { path: "screens/settings.html", html: SETTINGS },
        { path: "blocks/row.html", html: ROW },
        { path: "assets/dot.png", base64: Buffer.from([137, 80, 78, 71]).toString("base64") },
      ],
      note: "first",
    });
    expect(w.isError).toBeFalsy();
    const out = tools.twin_write.output.parse(w.structuredContent);
    expect(out.version).toBe(1);
    expect(out.warnings).toEqual([
      expect.objectContaining({ rule: "off-token", path: "blocks/row.html", severity: "warn" }),
    ]);

    const r = tools.twin_read.output.parse((await h.call("twin_read")).structuredContent);
    expect(r.version).toBe(1);
    expect(r.files.map((f) => f.path)).toEqual([
      "assets/dot.png",
      "blocks/row.html",
      "screens/home.html",
      "screens/settings.html",
    ]);
    expect(r.files).toContainEqual({ path: "screens/home.html", html: HOME });
    expect(r.files).toContainEqual({ path: "assets/dot.png", base64: "iVBORw==" });
    expect(r.screens).toEqual([
      { id: "home", name: "Home", route: "/", tags: ["start"] },
      { id: "settings" },
    ]);
    expect(r.blocks).toEqual(["row"]);

    const one = await h.call("twin_read", { paths: ["screens/settings.html"] });
    expect((one.structuredContent as { files: unknown[] }).files).toEqual([
      { path: "screens/settings.html", html: SETTINGS },
    ]);
  });

  it("appends a version line with content-addressed objects", async () => {
    await h.call("twin_write", { files: [{ path: "screens/a.html", html: "<p>1</p>" }] });
    await h.call("twin_write", {
      files: [{ path: "screens/a.html", html: "<p>2</p>" }],
      note: "edit",
    });
    // Same content again: no new version.
    const same = await h.call("twin_write", {
      files: [{ path: "screens/a.html", html: "<p>2</p>" }],
    });
    expect((same.structuredContent as { version: number }).version).toBe(2);

    const twin = join(h.root, "kostprobe/twin");
    const lines = await readJsonl(join(twin, "versions.jsonl"), "version");
    expect(lines.map((l) => [l.v, l.note])).toEqual([
      [1, undefined],
      [2, "edit"],
    ]);
    const hash = lines[1]?.files["screens/a.html"] ?? "";
    expect(await readFile(join(twin, ".objects", hash), "utf8")).toBe("<p>2</p>");
    expect((await readdir(join(twin, ".objects"))).length).toBe(2);

    const v1 = await h.call("twin_read", { version: 1 });
    expect((v1.structuredContent as { files: unknown[] }).files).toEqual([
      { path: "screens/a.html", html: "<p>1</p>" },
    ]);
    expect(errorOf(await h.call("twin_read", { version: 9 })).code).toBe("E_NOT_FOUND");
  });

  it("records hand edits in twin/ as a manual-edit version before the next write", async () => {
    await h.call("twin_write", { files: [{ path: "screens/a.html", html: "<p>1</p>" }] });
    await h.put("kostprobe/twin/screens/a.html", "<p>by hand</p>");
    await h.put("kostprobe/twin/assets/hand.css", "p{}");
    const w = await h.call("twin_write", { files: [{ path: "screens/b.html", html: "<p>b</p>" }] });
    expect((w.structuredContent as { version: number }).version).toBe(3);

    const lines = await readJsonl(join(h.root, "kostprobe/twin/versions.jsonl"), "version");
    expect(lines.map((l) => [l.v, l.note, Object.keys(l.files)])).toEqual([
      [1, undefined, ["screens/a.html"]],
      [2, "manual edit", ["assets/hand.css", "screens/a.html"]],
      [3, undefined, ["assets/hand.css", "screens/a.html", "screens/b.html"]],
    ]);
    const v2 = await h.call("twin_read", { version: 2, paths: ["screens/a.html"] });
    expect((v2.structuredContent as { files: unknown[] }).files).toEqual([
      { path: "screens/a.html", html: "<p>by hand</p>" },
    ]);
  });

  it("rolls back by writing an old version with replace", async () => {
    await h.call("twin_write", { files: [{ path: "screens/a.html", html: "<p>1</p>" }] });
    await h.call("twin_write", {
      files: [
        { path: "screens/a.html", html: "<p>2</p>" },
        { path: "screens/b.html", html: "<p>b</p>" },
      ],
    });
    const v1 = tools.twin_read.output.parse(
      (await h.call("twin_read", { version: 1 })).structuredContent,
    );
    const w = await h.call("twin_write", {
      files: v1.files,
      replace: true,
      note: "rollback to v1",
    });
    expect((w.structuredContent as { version: number }).version).toBe(3);
    const now = tools.twin_read.output.parse((await h.call("twin_read")).structuredContent);
    expect(now).toMatchObject({ version: 3, files: v1.files });
    const lines = await readJsonl(join(h.root, "kostprobe/twin/versions.jsonl"), "version");
    expect(lines[2]).toMatchObject({ note: "rollback to v1", files: lines[0]?.files });

    // With replace, links are checked against the written files only.
    const r = await h.call("twin_write", {
      files: [{ path: "screens/c.html", html: '<a href="kp:screen/a">a</a>' }],
      replace: true,
    });
    expect((r.structuredContent as { warnings: { rule: string }[] }).warnings).toEqual([
      expect.objectContaining({ rule: "broken-link" }),
    ]);
  });

  it("serialises concurrent writes with the project lock", async () => {
    await Promise.all(
      [1, 2, 3, 4].map((n) =>
        h.call("twin_write", { files: [{ path: `screens/s${n}.html`, html: `<p>${n}</p>` }] }),
      ),
    );
    const lines = await readJsonl(join(h.root, "kostprobe/twin/versions.jsonl"), "version");
    expect(lines.map((l) => l.v)).toEqual([1, 2, 3, 4]);
    expect(Object.keys(lines[3]?.files ?? {})).toHaveLength(4);
  });

  it("reports broken links and missing blocks as issues", async () => {
    const w = await h.call("twin_write", {
      files: [{ path: "screens/x.html", html: '<a href="kp:screen/nope">n</a>' }],
    });
    expect((w.structuredContent as { warnings: { rule: string }[] }).warnings).toEqual([
      expect.objectContaining({ rule: "broken-link", severity: "error" }),
    ]);
    const b = await h.call("twin_write", {
      files: [{ path: "screens/y.html", html: '<kp-block name="gone"></kp-block>' }],
    });
    expect((b.structuredContent as { warnings: { rule: string }[] }).warnings).toEqual([
      expect.objectContaining({ rule: "render", path: "screens/y.html" }),
    ]);
  });

  it("rejects scripts with E_SCRIPT and writes nothing", async () => {
    const r = await h.call("twin_write", {
      files: [
        { path: "screens/ok.html", html: "<p>ok</p>" },
        { path: "screens/bad.html", html: '<p onclick="x()">bad</p>' },
      ],
    });
    expect(errorOf(r).code).toBe("E_SCRIPT");
    const svg = await h.call("twin_write", {
      files: [
        { path: "assets/x.svg", base64: Buffer.from("<svg><script/></svg>").toString("base64") },
      ],
    });
    expect(errorOf(svg).code).toBe("E_SCRIPT");
    expect((await h.call("twin_read")).structuredContent).toMatchObject({ files: [], version: 0 });
  });

  it.each([
    "versions.jsonl",
    ".objects/abc",
    "screens/../versions.jsonl",
    "screens/../.objects/abc",
    "/etc/passwd",
    "screens/x.json",
  ])("rejects the path %s with E_PATH", async (path) => {
    const e = errorOf(await h.call("twin_write", { files: [{ path, html: "x" }] }));
    expect(e.code).toBe("E_PATH");
    expect(e.hint).toMatch(/screens\//);
    expect(errorOf(await h.call("twin_read", { paths: [path] })).code).toBe("E_PATH");
  });

  it("answers E_SCHEMA with the field for bad input", async () => {
    const e = errorOf(await h.call("twin_write", { files: [] }));
    expect(e).toMatchObject({ code: "E_SCHEMA" });
    expect(e.message).toMatch(/files/);
  });

  it("finds the project from a subdirectory or projectRoot", async () => {
    await h.call("twin_write", {
      files: [{ path: "screens/a.html", html: "<p>1</p>" }],
      projectRoot: join(h.root, "src/deep"),
    });
    expect((await h.call("twin_read")).structuredContent).toMatchObject({ version: 1 });
  });
});

describe("project root", () => {
  it("answers E_NOT_FOUND without kostprobe/config.json", async () => {
    const bare = await harness({ config: false });
    try {
      const e = errorOf(await bare.call("twin_read"));
      expect(e.code).toBe("E_NOT_FOUND");
      expect(e.hint).toMatch(/kostprobe init/);
    } finally {
      await bare.close();
    }
  });
});
