import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { KpError } from "../errors.ts";
import { type Format, load } from "../migrations/index.ts";

const TWIN_EXT = /\.(html|css|js|woff2|woff|ttf|otf|png|jpg|jpeg|webp|svg)$/i;

function pathError(rel: string, why: string): KpError {
  return new KpError(
    "E_PATH",
    `Path not allowed: ${JSON.stringify(rel)} (${why})`,
    "Use a POSIX path relative to kostprobe/twin/ that starts with screens/, blocks/ or assets/.",
  );
}

/** realpath of the deepest existing ancestor, plus the not-yet-existing rest. */
async function realpathLoose(p: string): Promise<string> {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return join(await realpath(cur), ...rest.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const parent = dirname(cur);
      if (parent === cur) throw e;
      rest.push(basename(cur));
      cur = parent;
    }
  }
}

function checkRelative(rel: string): void {
  if (rel.includes("\0")) throw pathError(rel, "NUL byte");
  if (rel === "" || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.includes("\\"))
    throw pathError(rel, "not a relative POSIX path");
  if (rel.split("/").includes("..")) throw pathError(rel, "contains ..");
}

/** The shape rules for a twin path (spec conventions), without touching the disk. */
export function checkTwinPath(rel: string): void {
  checkRelative(rel);
  if (!/^(screens|blocks|assets)\/./.test(rel))
    throw pathError(rel, "must start with screens/, blocks/ or assets/");
  if (!TWIN_EXT.test(rel)) throw pathError(rel, "file type not allowed");
}

/**
 * Resolve `rel` inside `root`, following symlinks, so the result can never escape `root`
 * (engineering.md §6.7). Works for files that don't exist yet.
 */
export async function resolveInside(root: string, rel: string): Promise<string> {
  checkRelative(rel);
  const realRoot = await realpath(root);
  const target = await realpathLoose(resolve(realRoot, rel));
  const r = relative(realRoot, target);
  if (r === "" || isAbsolute(r) || r === ".." || r.startsWith(`..${sep}`))
    throw pathError(rel, "escapes the root");
  return target;
}

/** A twin path: prefix and extension allow-list, then containment in `twinRoot`. */
export async function resolveTwinPath(twinRoot: string, rel: string): Promise<string> {
  checkTwinPath(rel);
  return resolveInside(twinRoot, rel);
}

/** Write via temp file + rename so readers never see a half-written file. */
export async function writeAtomic(
  path: string,
  data: string | Uint8Array,
  mode = 0o644,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  const fh = await open(tmp, "wx", mode);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/**
 * Append one JSON line with a single O_APPEND write, so concurrent appends never interleave.
 * Callers still serialise writes per project (spec: write lock).
 */
export async function appendJsonl(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const line = `${JSON.stringify(value)}\n`;
  const fh = await open(path, "a");
  try {
    await fh.write(line);
  } finally {
    await fh.close();
  }
}

export async function readJson<F extends Format>(path: string, format: F) {
  return load(format, parseJson(await readFile(path, "utf8"), path));
}

/** Read and validate every line. A torn last line (crash mid-write) is skipped. */
export async function readJsonl<F extends Format>(path: string, format: F) {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  // The last element is "" after a trailing newline, or a torn line: drop it either way.
  return text
    .split("\n")
    .slice(0, -1)
    .filter((l) => l.trim() !== "")
    .map((l) => load(format, parseJson(l, path)));
}

function parseJson(text: string, path: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new KpError(
      "E_SCHEMA",
      `Invalid JSON in ${path}`,
      `Fix or restore ${path} (git checkout).`,
    );
  }
}
