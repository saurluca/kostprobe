import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadTailwind } from "../../src/tailwind/v4.ts";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");

const SCREEN = `<main class="flex flex-col gap-2 p-4 md:p-8">
  <h1 class="text-2xl font-semibold text-brand">Settings</h1>
  <section class="rounded-card bg-brand text-white hover:bg-blue-800 card font-display">
    <a href="kp:screen/home" class="underline decoration-2">Back</a>
  </section>
</main>`;

// The version banner changes with every Tailwind release; the rest must not.
const normalise = (css: string) => css.replace(/tailwindcss v4\.\d+\.\d+/g, "tailwindcss v4.x");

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
  if (nodeModules) await symlink(nodeModules, join(dir, "node_modules"), "junction");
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
