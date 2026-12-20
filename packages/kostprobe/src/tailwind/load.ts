import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { KpError } from "../errors.ts";
import type { Config } from "../schema/files.ts";
import { installedTailwind, twError } from "./detect.ts";
import { loadTailwindV3 } from "./v3.ts";
import { loadTailwind, type Tailwind } from "./v4.ts";

type Fonts = NonNullable<Config["fonts"]>;
const FORMATS: Record<string, string> = {
  ".woff2": "woff2",
  ".woff": "woff",
  ".ttf": "truetype",
  ".otf": "opentype",
};
const FIX = "Fix `fonts` in kostprobe/config.json.";

/**
 * `@font-face` rules for `config.fonts`. Project files are inlined as data URLs, so they work on the
 * prototype origin and in shares; `http(s):` and `data:` sources are used as they are.
 */
export async function fontFaces(root: string, fonts: Fonts): Promise<string> {
  const rules: string[] = [];
  for (const f of fonts) {
    let src = `url(${JSON.stringify(f.src)})`;
    if (!/^(?:https?|data):/i.test(f.src)) {
      const ext = extname(f.src).toLowerCase();
      const file = resolve(root, f.src);
      const rel = relative(root, file);
      if (!FORMATS[ext] || rel.startsWith("..") || isAbsolute(rel))
        throw new KpError(
          "E_PATH",
          `Font ${f.src} must be a .woff2, .woff, .ttf or .otf file inside the project.`,
          FIX,
        );
      const body = await readFile(file).catch(() => {
        throw new KpError("E_NOT_FOUND", `Font not found: ${f.src}`, FIX);
      });
      src = `url("data:font/${ext.slice(1)};base64,${body.toString("base64")}") format("${FORMATS[ext]}")`;
    }
    rules.push(
      `@font-face {\n  font-family: ${JSON.stringify(f.family)};\n  src: ${src};\n` +
        (f.weight ? `  font-weight: ${f.weight};\n` : "") +
        (f.style ? `  font-style: ${f.style};\n` : "") +
        "}\n",
    );
  }
  return rules.join("");
}

/**
 * The adapter for the project's installed Tailwind: v3 (NativeWind 4 included) or v4. The fonts
 * come last, so they win over the entry's own `@font-face` rules, whose relative URLs don't resolve.
 */
export async function loadAdapter(
  root: string,
  config: Pick<Config, "css" | "tailwind" | "fonts">,
): Promise<Tailwind> {
  const { dir, version, major } = await installedTailwind(root);
  if (config.tailwind !== "auto" && config.tailwind !== `v${major}`)
    throw twError(
      `kostprobe/config.json says "tailwind": "${config.tailwind}", but tailwindcss ${version} is installed.`,
      'Set "tailwind" to "auto" in kostprobe/config.json.',
    );
  const tw =
    major === "3"
      ? await loadTailwindV3(root, dir, version, config.css.css, config.css.config)
      : await loadTailwind(root, config.css.css);
  const fonts = config.fonts ?? [];
  if (!fonts.length) return tw;
  return {
    version,
    compile: async (html) => `${await tw.compile(html)}${await fontFaces(root, fonts)}`,
  };
}
