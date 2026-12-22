import { join } from "node:path";
import { findBrowser, noBrowser } from "../browser.ts";
import { KpError } from "../errors.ts";
import { readJson } from "./files.ts";
import { loadRound } from "./rounds.ts";
import type { Daemon } from "./server.ts";
import type { In, Out } from "./twin.ts";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
// Launch, load and capture each get this much, so the call stays under the 45 s limit.
// Budget within the 45 s tool limit: a cold browser start on a busy machine is the slow part.
const LAUNCH_MS = 25_000;
const STEP_MS = 8_000;

/** What the agent may screenshot by URL: only the user's own machine (spec §3). */
function localUrl(raw: string): string {
  const u = new URL(raw);
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !LOCAL_HOSTS.has(u.hostname))
    throw new KpError(
      "E_SCHEMA",
      `target.url must be a local http(s) URL, not ${u.origin}.`,
      "Use http://127.0.0.1:<port>/… (or localhost) for your running app.",
    );
  return u.href;
}

/** The prototype URL for a twin screen or a round item's entry screen. */
async function protoUrl(
  daemon: Daemon,
  root: string,
  target: { path: string } | { roundId: string; itemId: string },
): Promise<string> {
  const projectId = await daemon.registerProject(root);
  if ("path" in target) {
    const m = /^screens\/([a-z0-9-]+)\.html$/.exec(target.path);
    if (!m)
      throw new KpError(
        "E_SCHEMA",
        `target.path ${target.path} is not a screen.`,
        "Pass a screen path such as screens/home.html.",
      );
    return daemon.prototypeUrl(projectId, "current", m[1] as string, true);
  }
  const round = await loadRound(root, target.roundId);
  const item = round.items.find((i) => i.id === target.itemId);
  if (!item)
    throw new KpError(
      "E_SCHEMA",
      `Round ${round.id} has no item ${target.itemId}.`,
      `Use one of: ${round.items.map((i) => i.id).join(", ")}.`,
    );
  return daemon.prototypeUrl(projectId, `${round.id}:${item.id}`, item.entry, true);
}

/** A prototype answers `E_CODE: message\nhint` when it can't render (proto.ts). */
function protoError(status: number, body: string): KpError {
  const m = /^(E_[A-Z_]+): (.*)\n(.*)/.exec(body);
  if (m) return new KpError(m[1] as KpError["code"], m[2] as string, m[3] as string);
  return new KpError("E_DAEMON", `The prototype answered HTTP ${status}.`, "See the daemon log.");
}

/**
 * `screenshot` (spec §3): a PNG of a twin screen, a round item's entry screen, or a local URL, at
 * the given viewport or the project's. `png` is base64; the shim turns it into MCP image content.
 */
export function createScreenshot(daemon: () => Daemon, browser = () => findBrowser()) {
  return async (
    root: string,
    input: In<"screenshot">,
  ): Promise<Out<"screenshot"> & { png: string }> => {
    const url =
      "url" in input.target
        ? localUrl(input.target.url)
        : await protoUrl(daemon(), root, input.target);
    const viewport =
      input.viewport ?? (await readJson(join(root, "kostprobe", "config.json"), "config")).viewport;
    const executablePath = await browser();
    if (!executablePath) throw noBrowser();

    const { chromium } = await import("playwright-core");
    const b = await chromium.launch({ executablePath, timeout: LAUNCH_MS }).catch((e: unknown) => {
      throw new KpError(
        "E_BROWSER",
        `${executablePath} did not start: ${String(e).split("\n")[0]}`,
        "Run `kostprobe doctor`.",
      );
    });
    try {
      const page = await b.newPage({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
      });
      const res = await page.goto(url, { waitUntil: "load", timeout: STEP_MS }).catch(() => {
        throw new KpError(
          "E_NOT_FOUND",
          `Could not load ${url}.`,
          "Is the app running on that port? Check the URL and try again.",
        );
      });
      if (!("url" in input.target) && res && !res.ok())
        throw protoError(res.status(), await res.text());
      const png = await page.screenshot({ type: "png", timeout: STEP_MS });
      // PNG IHDR: width and height are the big-endian words at bytes 16 and 20.
      return {
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
        png: png.toString("base64"),
      };
    } finally {
      await b.close();
    }
  };
}
