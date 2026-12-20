import { existsSync, realpathSync } from "node:fs";
import Module from "node:module";
import { join, resolve, sep } from "node:path";
import { KpError } from "../errors.ts";
import { shimNativewind } from "./nativewind.ts";
import { findPackage, hashFiles, readEntry, type Tailwind } from "./v4.ts";

// The slices of tailwindcss 3.x and postcss 8 we use.
type Processor = { process(css: string, opts: { from: string }): Promise<{ css: string }> };
type Postcss = (plugins: unknown[]) => Processor;
type TwPlugin = (config: object) => unknown;
type LoadConfig = (path: string) => object;

/**
 * Load the project's own Tailwind v3: its tailwind.config (NativeWind's preset included), with
 * `content` replaced by the twin's HTML, run through the PostCSS that tailwindcss itself depends on.
 */
export async function loadTailwindV3(
  projectRoot: string,
  twDir: string,
  version: string,
  cssEntry: string,
  configFile?: string,
): Promise<Tailwind> {
  const require = Module.createRequire(join(twDir, "package.json"));
  const tailwindcss = require(twDir) as TwPlugin;
  // postcss is a dependency of tailwindcss 3, so it sits next to it.
  const postcssDir = await findPackage(twDir, "postcss");
  if (!postcssDir)
    throw new KpError(
      "E_TAILWIND",
      `tailwindcss ${version} has no postcss next to it.`,
      "Reinstall the project's dependencies.",
    );
  const postcss = require(postcssDir) as Postcss;
  // tailwindcss/loadConfig (3.3+) also loads ESM and TypeScript configs.
  const loadConfig = join(twDir, "loadConfig.js");
  const load = existsSync(loadConfig)
    ? (require(loadConfig) as LoadConfig)
    : (p: string) => require(p) as object;
  const entry = resolve(projectRoot, cssEntry);
  const configPath = configFile && resolve(projectRoot, configFile);
  let cached: { hash: string; deps: string[]; config: object } | undefined;

  // Reloaded when the config or a project file it required changes.
  async function config(): Promise<object> {
    if (!configPath) return {};
    if (cached && cached.hash === (await hashFiles(cached.deps))) return cached.config;
    if (!existsSync(configPath))
      throw new KpError(
        "E_NOT_FOUND",
        `Tailwind config not found: ${configFile}`,
        "Set `css.config` in kostprobe/config.json to the project's tailwind.config file.",
      );
    const path = realpathSync(configPath); // require.cache keys are real paths
    for (const d of cached?.deps ?? [path]) delete require.cache[d];
    const before = new Set(Object.keys(require.cache));
    shimNativewind(path);
    const loaded = load(path);
    const deps = [
      path,
      ...Object.keys(require.cache).filter(
        (k) => !before.has(k) && k !== path && !k.includes(`${sep}node_modules${sep}`),
      ),
    ];
    cached = { hash: await hashFiles(deps), deps, config: loaded };
    return loaded;
  }

  return {
    version,
    async compile(html) {
      const css = await readEntry(projectRoot, cssEntry);
      const content = html.map((raw) => ({ raw, extension: "html" }));
      const plugin = tailwindcss({ ...(await config()), content });
      // A fixed `from` lets Tailwind drop the previous context instead of keeping one per call.
      return (await postcss([plugin]).process(css, { from: entry })).css;
    },
  };
}
