import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectTailwind, parseFonts } from "../src/tailwind/detect.ts";

async function project(files: Record<string, string>, twVersion?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kp-detect-"));
  if (twVersion)
    files["node_modules/tailwindcss/package.json"] = JSON.stringify({ version: twVersion });
  for (const [p, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, p)), { recursive: true });
    await writeFile(join(dir, p), content);
  }
  return dir;
}

describe("detectTailwind", () => {
  it("finds a v4 entry, skipping node_modules and non-Tailwind CSS", async () => {
    const dir = await project(
      {
        "node_modules/lib/x.css": '@import "tailwindcss";',
        "src/reset.css": "* { margin: 0 }",
        "src/styles/global.css": "@import 'tailwindcss' prefix(tw);",
      },
      "4.1.0",
    );
    expect(await detectTailwind(dir)).toEqual({ version: "4.1.0", css: "src/styles/global.css" });
  });

  it("finds a v3 entry and its config file", async () => {
    const dir = await project(
      { "app/globals.css": "@tailwind base;\n@tailwind utilities;", "tailwind.config.ts": "" },
      "3.4.17",
    );
    expect(await detectTailwind(dir)).toEqual({
      version: "3.4.17",
      css: "app/globals.css",
      config: "tailwind.config.ts",
    });
  });

  it("gives E_TAILWIND without tailwindcss, for v5, and without a CSS entry", async () => {
    const hint = /Supported: tailwindcss 3\.x or 4\.x/;
    await expect(detectTailwind(await project({}))).rejects.toMatchObject({
      code: "E_TAILWIND",
      hint,
    });
    await expect(detectTailwind(await project({}, "5.0.0"))).rejects.toMatchObject({
      code: "E_TAILWIND",
      message: /5\.0\.0 is not supported/,
    });
    await expect(
      detectTailwind(await project({ "a.css": "body{}" }, "4.0.0")),
    ).rejects.toMatchObject({ code: "E_TAILWIND", hint: /@import "tailwindcss"/ });
  });
});

describe("parseFonts", () => {
  it("keeps local @font-face sources, relative to the project", () => {
    const css = `
      @font-face { font-family: "Inter"; src: url("../fonts/inter.woff2") format("woff2"); font-weight: 400; }
      @font-face { font-family: Serif Pro; src: url(serif.woff2); font-style: italic; }
      @font-face { font-family: "Remote"; src: url(https://cdn.example/r.woff2); }`;
    expect(parseFonts(css, "/p/src/css", "/p")).toEqual([
      { family: "Inter", src: "src/fonts/inter.woff2", weight: 400 },
      { family: "Serif Pro", src: "src/css/serif.woff2", style: "italic" },
    ]);
    expect(parseFonts("--font-display: Inter;", "/p", "/p")).toBeUndefined();
  });
});
