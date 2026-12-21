import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findBrowser, playwrightBrowsers, systemBrowsers } from "../src/browser.ts";

describe("browser lookup", () => {
  it("knows the usual Chrome and Chromium paths per platform", () => {
    expect(systemBrowsers("linux")).toContain(join("/usr/bin", "chromium"));
    expect(systemBrowsers("darwin")[0]).toMatch(/Google Chrome\.app.*Google Chrome$/);
    const win = systemBrowsers("win32", { PROGRAMFILES: "C:\\Program Files" });
    expect(win).toEqual([
      join("C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    ]);
  });

  it("reads the headless shell's path from the pinned playwright-core", () => {
    const [shell, chromium] = playwrightBrowsers();
    expect(shell).toMatch(/headless[_-]shell/);
    expect(chromium).toMatch(/chromium/i);
  });

  it("returns the first candidate that exists, or nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kp-browser-"));
    const exe = join(dir, "chrome");
    await writeFile(exe, "", { mode: 0o755 });
    expect(await findBrowser([join(dir, "missing"), exe])).toBe(exe);
    expect(await findBrowser([join(dir, "missing")])).toBeUndefined();
  });
});
