import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  appendJsonl,
  readJson,
  readJsonl,
  resolveInside,
  resolveTwinPath,
  writeAtomic,
} from "../src/daemon/files.ts";
import { kostprobeHome } from "../src/home.ts";

let root: string;
let outside: string;
beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), "kp-files-"));
  root = join(base, "twin");
  outside = join(base, "outside");
  await mkdir(join(root, "screens"), { recursive: true });
  await mkdir(outside);
});

const rejects = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: "E_PATH" });

describe("resolveInside", () => {
  it("resolves existing and new files inside the root", async () => {
    await writeFile(join(root, "screens/a.html"), "x");
    await expect(resolveInside(root, "screens/a.html")).resolves.toMatch(/screens[/\\]a\.html$/);
    await expect(resolveInside(root, "screens/new/b.html")).resolves.toMatch(/b\.html$/);
  });

  it.each([
    ["traversal", "screens/../../outside/x.html"],
    ["absolute", "/etc/passwd"],
    ["drive letter", "C:/Windows/x.html"],
    ["backslash", "screens\\..\\..\\x.html"],
    ["NUL byte", "screens/a.html\0.png"],
    ["empty", ""],
  ])("rejects %s", async (_, rel) => {
    await rejects(resolveInside(root, rel));
  });

  it.skipIf(process.platform === "win32")("rejects a symlink that escapes the root", async () => {
    await symlink(outside, join(root, "screens/link"));
    await rejects(resolveInside(root, "screens/link/x.html"));
  });

  it.skipIf(process.platform === "win32")("rejects a symlinked file pointing outside", async () => {
    await writeFile(join(outside, "secret.html"), "s");
    await symlink(join(outside, "secret.html"), join(root, "screens/s.html"));
    await rejects(resolveInside(root, "screens/s.html"));
  });
});

describe("resolveTwinPath", () => {
  it("allows the twin prefixes and file types", async () => {
    await expect(resolveTwinPath(root, "assets/font.woff2")).resolves.toBeTruthy();
  });

  it.each(["versions.jsonl", ".objects/abc", "screens/a.exe", "rounds/x.html"])(
    "rejects %s",
    async (rel) => {
      await rejects(resolveTwinPath(root, rel));
    },
  );
});

describe("writeAtomic", () => {
  it("writes, replaces and leaves no temp files", async () => {
    const f = join(root, "deep/dir/file.json");
    await writeAtomic(f, "one");
    await writeAtomic(f, "two");
    expect(await readFile(f, "utf8")).toBe("two");
    expect(await readdir(join(root, "deep/dir"))).toEqual(["file.json"]);
  });
});

describe("JSONL", () => {
  const line = (i: number) => ({
    schemaVersion: 1,
    at: "2026-12-20T10:00:00Z",
    reviewer: { kind: "owner" },
    type: "reason",
    itemId: "a",
    chips: [],
    note: `n${i} ${"x".repeat(200)}`,
  });

  it("keeps every line intact under 200 concurrent appends", async () => {
    const f = join(root, "feedback.jsonl");
    await Promise.all(Array.from({ length: 200 }, (_, i) => appendJsonl(f, line(i))));
    const events = await readJsonl(f, "feedback");
    expect(events).toHaveLength(200);
  });

  it("skips a torn last line and returns [] for a missing file", async () => {
    const f = join(root, "torn.jsonl");
    await writeFile(f, `${JSON.stringify(line(1))}\n{"schemaVersion":1,"at`);
    expect(await readJsonl(f, "feedback")).toHaveLength(1);
    expect(await readJsonl(join(root, "missing.jsonl"), "feedback")).toEqual([]);
  });
});

describe("readJson", () => {
  it("validates on read and reports bad JSON as E_SCHEMA", async () => {
    const f = join(root, "lock.json");
    await writeFile(f, "{not json");
    await expect(readJson(f, "lockfile")).rejects.toMatchObject({ code: "E_SCHEMA" });
    await writeFile(f, JSON.stringify({ schemaVersion: 1, port: 0 }));
    await expect(readJson(f, "lockfile")).rejects.toMatchObject({ code: "E_SCHEMA" });
  });
});

describe("kostprobeHome", () => {
  it("honours KOSTPROBE_HOME", () => {
    expect(kostprobeHome({ KOSTPROBE_HOME: "/tmp/kp" })).toBe("/tmp/kp");
    expect(kostprobeHome({})).toMatch(/\.kostprobe$/);
  });
});
