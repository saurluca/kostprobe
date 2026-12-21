import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { KpError } from "./errors.ts";

const require = createRequire(import.meta.url);

/** Where Chrome or Chromium is usually installed on this platform, most common first. */
export function systemBrowsers(platform = process.platform, env = process.env): string[] {
  if (platform === "darwin")
    return ["/Applications", join(homedir(), "Applications")].flatMap((dir) => [
      join(dir, "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
      join(dir, "Chromium.app", "Contents", "MacOS", "Chromium"),
    ]);
  if (platform === "win32")
    return [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]
      .filter((d): d is string => !!d)
      .map((d) => join(d, "Google", "Chrome", "Application", "chrome.exe"));
  return [
    ...["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"].map((b) =>
      join("/usr/bin", b),
    ),
    "/snap/bin/chromium",
  ];
}

interface Registry {
  findExecutable?: (name: string) => { executablePath?: () => string | undefined } | undefined;
}

/**
 * Playwright's own downloads for the pinned playwright-core: the headless shell (what `doctor`
 * installs), then full Chromium. playwright-core exports no API for the shell's path, so this reads
 * its registry and returns nothing if that ever changes shape (a test pins it).
 */
export function playwrightBrowsers(): string[] {
  const core = require("playwright-core/lib/coreBundle") as { registry?: { registry?: Registry } };
  const reg = core.registry?.registry;
  return ["chromium-headless-shell", "chromium"]
    .map((n) => reg?.findExecutable?.(n)?.executablePath?.())
    .filter((p): p is string => typeof p === "string");
}

/** The first browser that exists: a system Chrome or Chromium, else Playwright's download. */
export async function findBrowser(
  candidates: readonly string[] = [...systemBrowsers(), ...playwrightBrowsers()],
): Promise<string | undefined> {
  for (const p of candidates) {
    if (
      await access(p, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return p;
  }
  return undefined;
}

export const noBrowser = (): KpError =>
  new KpError(
    "E_BROWSER",
    "No Chrome, Chromium or headless shell found.",
    "Run `kostprobe doctor`; it installs the headless shell (about 100 MB), or install Chrome.",
  );

/** `playwright-core install chromium-headless-shell`, output to the terminal. Resolves the exit code. */
export function installHeadlessShell(): Promise<number> {
  const cli = join(dirname(require.resolve("playwright-core/package.json")), "cli.js");
  return new Promise((ok) => {
    const child = spawn(process.execPath, [cli, "install", "chromium-headless-shell"], {
      stdio: "inherit",
    });
    child.on("error", () => ok(1));
    child.on("exit", (code) => ok(code ?? 1));
  });
}
