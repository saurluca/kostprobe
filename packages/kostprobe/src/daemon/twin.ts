import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { z } from "zod";
import { KpError } from "../errors.ts";
import { SCHEMA_VERSION } from "../schema/common.ts";
import type { VersionLine } from "../schema/files.ts";
import type { CheckIssue, TwinFile, tools } from "../schema/tools.ts";
import { staticCheck } from "./check.ts";
import { appendJsonl, readJsonl, resolveTwinPath, writeAtomic } from "./files.ts";
import { withLock } from "./project.ts";
import { assertNoScript, type ReadTwin, screenMeta } from "./render.ts";

export type In<T extends keyof typeof tools> = z.infer<(typeof tools)[T]["input"]>;
export type Out<T extends keyof typeof tools> = z.infer<(typeof tools)[T]["output"]>;

const TEXT = /\.(html|css|js|svg)$/i;
const ID_FILE = /^(screens|blocks)\/([a-z0-9-]+)\.html$/;

export const twinDir = (root: string): string => join(root, "kostprobe", "twin");
const versionsPath = (root: string) => join(twinDir(root), "versions.jsonl");
const objectPath = (root: string, hash: string) => join(twinDir(root), ".objects", hash);
export const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

export const bytesOf = (f: TwinFile): Buffer =>
  "html" in f ? Buffer.from(f.html, "utf8") : Buffer.from(f.base64, "base64");

/** Text content, for checks: `html` files, plus SVGs sent as base64 (they can carry scripts). */
export function textOf(f: TwinFile): string | undefined {
  if ("html" in f) return f.html;
  return /\.svg$/i.test(f.path) ? Buffer.from(f.base64, "base64").toString("utf8") : undefined;
}

const toTwinFile = (path: string, data: Buffer): TwinFile =>
  TEXT.test(path)
    ? { path, html: data.toString("utf8") }
    : { path, base64: data.toString("base64") };

/**
 * A file from the first of `roots` that has it (a round branch over the twin), each read
 * contained in its root with the allowed types only. A missing root counts as empty.
 */
export async function readLayered(
  roots: readonly string[],
  rel: string,
): Promise<Buffer | undefined> {
  for (const r of roots) {
    try {
      return await readFile(await resolveTwinPath(r, rel));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return undefined;
}

/** A `ReadTwin` over several roots: the first that has the file wins. */
export function layered(...roots: string[]): ReadTwin {
  return async (rel) => (await readLayered(roots, rel))?.toString("utf8");
}

/** Every file now under `twin/screens`, `blocks` and `assets` (dotfiles and symlinks skipped). */
async function currentFiles(root: string): Promise<Map<string, Buffer>> {
  const twin = twinDir(root);
  const out = new Map<string, Buffer>();
  for (const top of ["screens", "blocks", "assets"]) {
    const entries = await readdir(join(twin, top), { recursive: true, withFileTypes: true }).catch(
      () => [],
    );
    for (const d of entries) {
      if (!d.isFile() || d.name.startsWith(".")) continue;
      const rel = relative(twin, join(d.parentPath, d.name)).split(sep).join("/");
      out.set(rel, await readFile(join(twin, rel)));
    }
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export const readVersions = (root: string): Promise<VersionLine[]> =>
  readJsonl(versionsPath(root), "version");

export async function currentVersion(root: string): Promise<number> {
  return (await readVersions(root)).at(-1)?.v ?? 0;
}

/**
 * Record what is in `twin/` now as a version (spec §2.3), storing each content once in
 * `.objects/`. Returns the last version unchanged if nothing differs. Call under the write lock.
 */
export async function commitVersion(
  root: string,
  extra: { note?: string; roundId?: string } = {},
): Promise<number> {
  const files: Record<string, string> = {};
  for (const [path, data] of await currentFiles(root)) {
    const hash = sha256(data);
    files[path] = hash;
    const obj = objectPath(root, hash);
    if (!(await stat(obj).catch(() => undefined))) await writeAtomic(obj, data);
  }
  const last = (await readVersions(root)).at(-1);
  if (!last && Object.keys(files).length === 0) return 0; // an empty twin is version 0
  if (last && JSON.stringify(last.files) === JSON.stringify(files)) return last.v;
  const line: VersionLine = {
    schemaVersion: SCHEMA_VERSION,
    v: (last?.v ?? 0) + 1,
    at: new Date().toISOString(),
    ...(extra.roundId !== undefined && { roundId: extra.roundId }),
    files,
    ...(extra.note !== undefined && { note: extra.note }),
  };
  await appendJsonl(versionsPath(root), line);
  return line.v;
}

/** Record hand edits in `twin/` since the last version as their own version (spec §2.3). */
export const commitManualEdits = (root: string): Promise<number> =>
  commitVersion(root, { note: "manual edit" });

/**
 * The static check rules for `files` laid over the current twin (or alone, if `over` is false);
 * renders the written screens plus `screens` (e.g. a round item's entry).
 */
export async function checkFiles(
  root: string,
  files: readonly TwinFile[],
  screens: readonly string[] = [],
  over = true,
): Promise<CheckIssue[]> {
  const incoming = new Map(files.map((f) => [f.path, f]));
  const twin = over ? layered(twinDir(root)) : async () => undefined;
  const read: ReadTwin = async (rel) => {
    const f = incoming.get(rel);
    return f ? (textOf(f) ?? "") : twin(rel);
  };
  const texts = files.flatMap((f) => {
    const t = textOf(f);
    return t === undefined ? [] : [[f.path, t] as const];
  });
  const written = files.flatMap((f) => {
    const m = ID_FILE.exec(f.path);
    return m?.[1] === "screens" ? [m[2] as string] : [];
  });
  return staticCheck(texts, read, [...screens, ...written]);
}

/** Write `files` under `dir` (a twin or a branch), each path contained in `dir`. */
export async function writeFiles(dir: string, files: readonly TwinFile[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  const targets = await Promise.all(files.map((f) => resolveTwinPath(dir, f.path)));
  await Promise.all(files.map((f, i) => writeAtomic(targets[i] as string, bytesOf(f))));
}

export function twinWrite(root: string, input: In<"twin_write">): Promise<Out<"twin_write">> {
  return withLock(root, async () => {
    for (const f of input.files) {
      const t = textOf(f);
      if (t !== undefined) assertNoScript(t, f.path);
    }
    const warnings = await checkFiles(root, input.files, [], !input.replace);
    await commitManualEdits(root);
    if (input.replace) {
      const keep = new Set(input.files.map((f) => f.path));
      for (const p of (await currentFiles(root)).keys())
        if (!keep.has(p)) await rm(join(twinDir(root), p));
    }
    await writeFiles(twinDir(root), input.files);
    const version = await commitVersion(root, input.note === undefined ? {} : { note: input.note });
    return { version, warnings };
  });
}

export async function twinRead(root: string, input: In<"twin_read">): Promise<Out<"twin_read">> {
  let version: number;
  let all: Map<string, Buffer>;
  if (input.version === undefined) {
    version = await currentVersion(root);
    all = await currentFiles(root);
  } else {
    const line = (await readVersions(root)).find((l) => l.v === input.version);
    if (!line)
      throw new KpError(
        "E_NOT_FOUND",
        `Twin version ${input.version} not found.`,
        "Call twin_read without version to see the current version number.",
      );
    version = line.v;
    all = new Map();
    for (const [p, h] of Object.entries(line.files))
      all.set(p, await readFile(objectPath(root, h)));
  }
  for (const p of input.paths ?? [])
    if (!all.has(p))
      throw new KpError(
        "E_NOT_FOUND",
        `No twin file ${p}.`,
        "Call twin_read without paths to list the twin's files.",
      );
  const wanted = input.paths ? new Set(input.paths) : undefined;
  const screens: Out<"twin_read">["screens"] = [];
  const blocks: string[] = [];
  for (const [p, data] of all) {
    const m = ID_FILE.exec(p);
    if (m?.[1] === "screens")
      screens.push({ id: m[2] as string, ...screenMeta(data.toString("utf8")) });
    if (m?.[1] === "blocks") blocks.push(m[2] as string);
  }
  return {
    version,
    files: [...all].filter(([p]) => !wanted || wanted.has(p)).map(([p, d]) => toTwinFile(p, d)),
    screens,
    blocks,
  };
}
