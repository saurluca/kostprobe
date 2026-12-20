import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { KpError } from "../errors.ts";

// The slices of @tailwindcss/node and @tailwindcss/oxide we use; identical from 4.0 to 4.3.
interface TwCompiler {
  build(candidates: string[]): string;
}
interface TwNode {
  compile(
    css: string,
    opts: { base: string; onDependency: (path: string) => void },
  ): Promise<TwCompiler>;
}
interface TwOxide {
  Scanner: new (
    opts: object,
  ) => {
    scanFiles(files: { content: string; extension: string }[]): string[];
  };
}

/** Packages that ship @tailwindcss/node and oxide as their own dependencies. */
const HOSTS = [
  "@tailwindcss/vite",
  "@tailwindcss/postcss",
  "@tailwindcss/cli",
  "@tailwindcss/webpack",
];
const SUPPORTED = "tailwindcss 4.x";

export interface Tailwind {
  /** Installed `tailwindcss` version. */
  version: string;
  /** CSS for every class used in `html`, with the project's theme. */
  compile(html: readonly string[]): Promise<string>;
}

/** Real path of `name`'s package folder as Node would find it from `fromDir`, or undefined. */
export async function findPackage(fromDir: string, name: string): Promise<string | undefined> {
  for (let dir = resolve(fromDir); ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    try {
      await readFile(join(candidate, "package.json"));
      return await realpath(candidate);
    } catch {
      if (dirname(dir) === dir) return undefined;
    }
  }
}

export async function readPkg(dir: string): Promise<{ version: string; entry: string }> {
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
    version: string;
    main?: string;
    exports?: string | Record<string, unknown>;
  };
  let dot = typeof pkg.exports === "object" ? pkg.exports["."] : pkg.exports;
  // Conditions in our order of preference; nested objects (types first, …) are walked.
  while (dot && typeof dot === "object") {
    const c = dot as Record<string, unknown>;
    dot = c.import ?? c.default ?? c.node ?? c.require;
  }
  return {
    version: pkg.version,
    entry: join(dir, typeof dot === "string" ? dot : (pkg.main ?? "index.js")),
  };
}

async function importPkg<T>(dir: string): Promise<T> {
  return (await import(pathToFileURL((await readPkg(dir)).entry).href)) as T;
}

/** sha256 over the paths and contents of `files` (a missing file hashes as empty). */
export async function hashFiles(files: readonly string[]): Promise<string> {
  const h = createHash("sha256");
  for (const f of files)
    h.update(f)
      .update("\0")
      .update(await readFile(f).catch(() => ""))
      .update("\0");
  return h.digest("hex");
}

/** The project's CSS entry, or E_NOT_FOUND. */
export async function readEntry(projectRoot: string, cssEntry: string): Promise<string> {
  try {
    return await readFile(resolve(projectRoot, cssEntry), "utf8");
  } catch {
    throw new KpError(
      "E_NOT_FOUND",
      `CSS entry not found: ${cssEntry}`,
      "Set `css.css` in kostprobe/config.json to the project's Tailwind CSS file.",
    );
  }
}

function twError(message: string): KpError {
  return new KpError(
    "E_TAILWIND",
    message,
    `Install ${SUPPORTED} in the project (supported: ${SUPPORTED}).`,
  );
}

/**
 * Load the project's own Tailwind v4 (never a bundled copy, engineering.md §2): class candidates
 * come from its `@tailwindcss/oxide` Scanner, CSS from its `@tailwindcss/node` `compile()`.
 */
export async function loadTailwind(projectRoot: string, cssEntry: string): Promise<Tailwind> {
  const twDir = await findPackage(projectRoot, "tailwindcss");
  if (!twDir) throw twError(`No tailwindcss found from ${projectRoot}.`);
  const { version } = await readPkg(twDir);
  if (!/^4\./.test(version)) throw twError(`tailwindcss ${version} is not supported.`);

  let nodeDir = await findPackage(projectRoot, "@tailwindcss/node");
  let oxideDir = await findPackage(projectRoot, "@tailwindcss/oxide");
  for (const host of HOSTS) {
    if (nodeDir && oxideDir) break;
    const hostDir = await findPackage(projectRoot, host);
    if (!hostDir) continue;
    nodeDir ??= await findPackage(hostDir, "@tailwindcss/node");
    oxideDir ??= await findPackage(hostDir, "@tailwindcss/oxide");
  }
  if (!nodeDir || !oxideDir)
    throw twError(
      `tailwindcss ${version} is installed, but no @tailwindcss/node or oxide was found.`,
    );
  const tw = await importPkg<TwNode>(nodeDir);
  const { Scanner } = await importPkg<TwOxide>(oxideDir);

  const entry = resolve(projectRoot, cssEntry);
  let cached: { hash: string; deps: string[]; compiler: TwCompiler } | undefined;

  async function compiler(): Promise<TwCompiler> {
    // The theme hash covers the CSS entry and every file it pulled in (imports, plugins).
    if (cached && cached.hash === (await hashFiles([entry, ...cached.deps])))
      return cached.compiler;
    const css = await readEntry(projectRoot, cssEntry);
    const deps: string[] = [];
    const c = await tw.compile(css, { base: dirname(entry), onDependency: (p) => deps.push(p) });
    cached = { hash: await hashFiles([entry, ...deps]), deps, compiler: c };
    return c;
  }

  return {
    version,
    async compile(html) {
      // A fresh Scanner each time: scanFiles only returns candidates it hasn't seen before.
      const candidates = new Scanner({}).scanFiles(
        html.map((content) => ({ content, extension: "html" })),
      );
      // build() is incremental inside one compiler: it only generates CSS for new candidates.
      return (await compiler()).build(candidates);
    },
  };
}
