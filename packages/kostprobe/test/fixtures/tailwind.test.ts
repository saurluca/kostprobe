import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fontFaces, loadAdapter } from "../../src/tailwind/load.ts";
import { loadTailwind } from "../../src/tailwind/v4.ts";
import { linkNodeModules } from "../helpers/link.ts";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");

const SCREEN = `<main class="flex flex-col gap-2 p-4 md:p-8">
  <h1 class="text-2xl font-semibold text-brand">Settings</h1>
  <section class="rounded-card bg-brand text-white hover:bg-blue-800 card font-display">
    <a href="kp:screen/home" class="underline decoration-2">Back</a>
  </section>
</main>`;

// The version banner changes with every Tailwind release; the rest must not.
const normalise = (css: string) =>
  css.replace(/tailwindcss v([34])\.\d+\.\d+/g, "tailwindcss v$1.x");

describe.each([
  ["tw4.0", "src/app.css", "4.0.0"],
  ["tw4-latest", "src/app.css", /^4\./],
  ["plain-web", "src/site.css", /^4\./],
])("%s", (fixture, css, version) => {
  it("compiles the twin's classes with the project's theme", async () => {
    const tw = await loadTailwind(join(FIXTURES, fixture), css);
    expect(tw.version).toMatch(version);
    const out = await tw.compile([SCREEN]);
    expect(out).toContain("--color-brand");
    await expect(normalise(out)).toMatchFileSnapshot(`../__golden__/${fixture}/screen.css`);
  });
});

async function tempProject(nodeModules?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kp-tw-"));
  if (nodeModules) await linkNodeModules(nodeModules, dir);
  return dir;
}

describe("loadTailwind", () => {
  it("recompiles when the theme changes", async () => {
    const dir = await tempProject(join(FIXTURES, "tw4-latest/node_modules"));
    const theme = (c: string) => `@import "tailwindcss";\n@theme { --color-brand: ${c}; }\n`;
    await writeFile(join(dir, "app.css"), theme("#111111"));
    const tw = await loadTailwind(dir, "app.css");
    expect(await tw.compile(['<p class="text-brand">'])).toContain("#111111");
    await writeFile(join(dir, "app.css"), theme("#222222"));
    const out = await tw.compile(['<p class="text-brand">']);
    expect(out).toContain("#222222");
    expect(out).not.toContain("#111111");
  });

  it("gives E_TAILWIND when tailwindcss is missing", async () => {
    await expect(loadTailwind(await tempProject(), "app.css")).rejects.toMatchObject({
      code: "E_TAILWIND",
      hint: /tailwindcss 4\.x/,
    });
  });

  it("gives E_TAILWIND for an unsupported version", async () => {
    const dir = await tempProject();
    await mkdir(join(dir, "node_modules/tailwindcss"), { recursive: true });
    await writeFile(
      join(dir, "node_modules/tailwindcss/package.json"),
      JSON.stringify({ name: "tailwindcss", version: "3.4.17" }),
    );
    await expect(loadTailwind(dir, "app.css")).rejects.toMatchObject({
      code: "E_TAILWIND",
      message: /3\.4\.17 is not supported/,
    });
  });

  it("gives E_NOT_FOUND for a missing CSS entry", async () => {
    const tw = await loadTailwind(join(FIXTURES, "tw4-latest"), "src/nope.css");
    await expect(tw.compile(["<p>"])).rejects.toMatchObject({ code: "E_NOT_FOUND" });
  });
});

// NativeWind's RN-only theme helpers must come out as browser CSS.
const NATIVE = `<div class="border border-hairline text-error web:italic shadow-md"></div>`;

describe.each([
  [
    "tw3",
    "src/app.css",
    [{ family: "Brand Sans", src: "src/fonts/brand-sans.woff2", weight: 400 }],
  ],
  ["nativewind4", "app/global.css", undefined],
])("%s", (fixture, css, fonts) => {
  it("compiles the twin's classes with the project's tailwind.config", async () => {
    const tw = await loadAdapter(join(FIXTURES, fixture), {
      css: { css, config: "tailwind.config.js" },
      tailwind: "auto",
      ...(fonts ? { fonts } : {}),
    });
    expect(tw.version).toBe("3.4.19");
    const out = await tw.compile([SCREEN, NATIVE]);
    expect(out).toContain("rgb(30 58 138"); // theme.extend.colors.brand
    expect(out).toContain("border-radius: 14px");
    await expect(normalise(out)).toMatchFileSnapshot(`../__golden__/${fixture}/screen.css`);
  });
});

describe("nativewind4", () => {
  it("shims hairlineWidth() and platformSelect() and runs the web preset", async () => {
    const tw = await loadAdapter(join(FIXTURES, "nativewind4"), {
      css: { css: "app/global.css", config: "tailwind.config.js" },
      tailwind: "v3",
    });
    const out = await tw.compile([NATIVE]);
    expect(out).toMatch(/\.border-hairline \{\s+border-width: 1px/);
    expect(out).toContain("rgb(220 38 38"); // platformSelect default, not ios/android
    expect(out).toContain("--css-interop-nativewind: true");
    expect(out).toMatch(/\.web\\:italic/);
  });

  it("shims the other helpers, and warns once on an unknown one and gives `initial`", async () => {
    const dir = await tempProject(join(FIXTURES, "nativewind4/node_modules"));
    await writeFile(join(dir, "app.css"), "@tailwind utilities;\n");
    await writeFile(
      join(dir, "tailwind.config.js"),
      `const t = require("nativewind/theme");
module.exports = {
  presets: [require("nativewind/preset")],
  theme: { extend: {
    spacing: {
      a: t.pixelScale(2), b: t.fontScale(), c: t.getPixelSizeForLayoutSize(3),
      d: t.roundToNearestPixel(4), e: t.pixelScaleSelect({ 1: "5px" }),
      f: t.fontScaleSelect({ default: "6px" }), x: t.futureHelper(),
    },
    colors: { sys: t.platformColor("systemRed", "#ff0000") },
  } },
};`,
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tw = await loadAdapter(dir, {
      css: { css: "app.css", config: "tailwind.config.js" },
      tailwind: "auto",
    });
    const out = await tw.compile([
      '<p class="p-a p-b p-c p-d p-e p-f p-x text-sys">',
      '<p class="p-x">',
    ]);
    for (const [cls, value] of Object.entries({
      a: "2px",
      b: "1px",
      c: "3px",
      d: "4px",
      e: "5px",
      f: "6px",
      x: "initial",
    }))
      expect(out).toMatch(new RegExp(`\\.p-${cls} \\{\\s+padding: ${value}`));
    expect(out).toContain("rgb(255 0 0");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("futureHelper() has no browser shim"),
    );
    warn.mockRestore();
  });
});

describe("loadAdapter", () => {
  const tw3 = join(FIXTURES, "tw3/node_modules");

  it("reloads tailwind.config when it changes", async () => {
    const dir = await tempProject(tw3);
    const config = (c: string) =>
      `module.exports = { theme: { extend: { colors: { brand: "${c}" } } } };`;
    await writeFile(join(dir, "app.css"), "@tailwind utilities;\n");
    await writeFile(join(dir, "tailwind.config.js"), config("#111111"));
    const tw = await loadAdapter(dir, {
      css: { css: "app.css", config: "tailwind.config.js" },
      tailwind: "auto",
    });
    expect(await tw.compile(['<p class="text-brand">'])).toContain("rgb(17 17 17");
    await writeFile(join(dir, "tailwind.config.js"), config("#222222"));
    const out = await tw.compile(['<p class="text-brand">']);
    expect(out).toContain("rgb(34 34 34");
    expect(out).not.toContain("rgb(17 17 17");
  });

  it("uses Tailwind's defaults without a config file", async () => {
    const dir = await tempProject(tw3);
    await writeFile(join(dir, "app.css"), "@tailwind utilities;\n");
    const tw = await loadAdapter(dir, { css: { css: "app.css" }, tailwind: "v3" });
    expect(await tw.compile(['<p class="p-4">'])).toContain("padding: 1rem");
  });

  it("gives E_NOT_FOUND for a missing config file or CSS entry", async () => {
    const dir = await tempProject(tw3);
    const missingConfig = await loadAdapter(dir, {
      css: { css: "app.css", config: "tailwind.config.js" },
      tailwind: "auto",
    });
    await writeFile(join(dir, "app.css"), "@tailwind utilities;\n");
    await expect(missingConfig.compile(["<p>"])).rejects.toMatchObject({
      code: "E_NOT_FOUND",
      message: /tailwind\.config\.js/,
    });
    const missingEntry = await loadAdapter(dir, { css: { css: "nope.css" }, tailwind: "auto" });
    await expect(missingEntry.compile(["<p>"])).rejects.toMatchObject({ code: "E_NOT_FOUND" });
  });

  it("gives E_TAILWIND when config.tailwind doesn't match the installed version", async () => {
    await expect(
      loadAdapter(join(FIXTURES, "tw3"), { css: { css: "src/app.css" }, tailwind: "v4" }),
    ).rejects.toMatchObject({ code: "E_TAILWIND", message: /says "tailwind": "v4"/ });
    await expect(
      loadAdapter(join(FIXTURES, "tw4-latest"), { css: { css: "src/app.css" }, tailwind: "v3" }),
    ).rejects.toMatchObject({ code: "E_TAILWIND" });
  });

  it("gives E_TAILWIND without tailwindcss", async () => {
    await expect(
      loadAdapter(await tempProject(), { css: { css: "app.css" }, tailwind: "auto" }),
    ).rejects.toMatchObject({ code: "E_TAILWIND", hint: /3\.x or 4\.x/ });
  });

  it("adds config.fonts to v4 CSS too", async () => {
    const tw = await loadAdapter(join(FIXTURES, "tw4-latest"), {
      css: { css: "src/app.css" },
      tailwind: "v4",
      fonts: [{ family: "Remote", src: "https://example.com/r.woff2", style: "italic" }],
    });
    expect(await tw.compile(["<p>"])).toContain(
      '@font-face {\n  font-family: "Remote";\n  src: url("https://example.com/r.woff2");\n  font-style: italic;\n}',
    );
  });
});

describe("fontFaces", () => {
  const root = join(FIXTURES, "tw3");

  it("inlines a project font as a data URL", async () => {
    const css = await fontFaces(root, [{ family: "A", src: "src/fonts/brand-sans.woff2" }]);
    expect(css).toMatch(/src: url\("data:font\/woff2;base64,[\w+/=]+"\) format\("woff2"\);/);
  });

  it("gives E_PATH outside the project or for another file type", async () => {
    for (const src of ["../tw4.0/package.json", "/etc/passwd.woff", "src/app.css"])
      await expect(fontFaces(root, [{ family: "A", src }])).rejects.toMatchObject({
        code: "E_PATH",
      });
  });

  it("gives E_NOT_FOUND for a missing font file", async () => {
    await expect(fontFaces(root, [{ family: "A", src: "src/nope.woff2" }])).rejects.toMatchObject({
      code: "E_NOT_FOUND",
    });
  });
});
