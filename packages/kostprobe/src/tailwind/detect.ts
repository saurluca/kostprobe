import { readdir, readFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { KpError } from "../errors.ts";
import type { Config } from "../schema/files.ts";
import { findPackage, readPkg } from "./v4.ts";

export interface Detected {
  /** Installed `tailwindcss` version. */
  version: string;
  /** Project-relative POSIX path of the CSS entry. */
  css: string;
  /** Project-relative `tailwind.config.*` (v3 only). */
  config?: string;
  fonts?: NonNullable<Config["fonts"]>;
}

const SUPPORTED = "tailwindcss 3.x or 4.x";
const ENTRY =
  /@import\s+(?:url\()?["']tailwindcss(?:\/[^"']*)?["']|@tailwind\s+(?:base|components|utilities)\b/;
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "kostprobe", "vendor"]);
const MAX_DEPTH = 4;

const toPosix = (p: string): string => p.split(sep).join(posix.sep);
export const twError = (message: string, hint = `Install ${SUPPORTED} in the project.`) =>
  new KpError("E_TAILWIND", message, `${hint} Supported: ${SUPPORTED}.`);

/** CSS files under `dir` (depth ≤ 4, no dot folders or build output), a folder's own files before its subfolders. */
async function cssFiles(dir: string, depth = 0): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const here = entries.filter((e) => e.isFile() && e.name.endsWith(".css"));
  const out = here.map((e) => join(dir, e.name));
  if (depth >= MAX_DEPTH) return out;
  for (const e of entries)
    if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name))
      out.push(...(await cssFiles(join(dir, e.name), depth + 1)));
  return out;
}

/** `@font-face` rules with a local `url()` src, as config fonts (src relative to the project). */
export function parseFonts(css: string, cssDir: string, root: string): Detected["fonts"] {
  const fonts: NonNullable<Detected["fonts"]> = [];
  for (const [, body = ""] of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = /font-family\s*:\s*["']?([^"';]+?)["']?\s*;/.exec(body)?.[1];
    const url = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(body)?.[1];
    if (!family || !url || /^(?:[a-z]+:|\/\/|\/)/i.test(url)) continue;
    const weight = Number(/font-weight\s*:\s*(\d+)/.exec(body)?.[1]);
    const style = /font-style\s*:\s*(normal|italic)/.exec(body)?.[1] as
      | "normal"
      | "italic"
      | undefined;
    fonts.push({
      family,
      src: toPosix(relative(root, join(cssDir, url))),
      ...(weight ? { weight } : {}),
      ...(style ? { style } : {}),
    });
  }
  return fonts.length ? fonts : undefined;
}

/** The project's installed `tailwindcss` (3.x or 4.x), or E_TAILWIND. */
export async function installedTailwind(
  root: string,
): Promise<{ dir: string; version: string; major: "3" | "4" }> {
  const dir = await findPackage(root, "tailwindcss");
  if (!dir) throw twError(`No tailwindcss found from ${root}.`);
  const { version } = await readPkg(dir);
  const major = /^(\d+)\./.exec(version)?.[1];
  if (major !== "3" && major !== "4") throw twError(`tailwindcss ${version} is not supported.`);
  return { dir, version, major };
}

/** Find the project's Tailwind (v3 or v4), its CSS entry, v3 config file and fonts. */
export async function detectTailwind(root: string): Promise<Detected> {
  const { version, major } = await installedTailwind(root);

  let entry: string | undefined;
  let css = "";
  for (const f of await cssFiles(root)) {
    css = await readFile(f, "utf8");
    if (ENTRY.test(css)) {
      entry = f;
      break;
    }
  }
  if (!entry)
    throw twError(
      `tailwindcss ${version} is installed, but no CSS file imports it.`,
      major === "4"
        ? 'Add `@import "tailwindcss";` to your main CSS file.'
        : "Add the `@tailwind` directives to your main CSS file.",
    );

  const found: Detected = { version, css: toPosix(relative(root, entry)) };
  if (major === "3") {
    const names = (await readdir(root)).filter((n) => /^tailwind\.config\.[cm]?[jt]s$/.test(n));
    const name = names.sort()[0];
    if (name) found.config = name;
  }
  const fonts = parseFonts(css, dirname(entry), root);
  if (fonts) found.fonts = fonts;
  return found;
}
