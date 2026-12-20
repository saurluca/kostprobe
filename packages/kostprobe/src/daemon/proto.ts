import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { KpError } from "../errors.ts";
import { resolveTwinPath } from "./files.ts";
import { renderScreen } from "./render.ts";

export const ALPINE_PATH = "/_kp/alpine.js";
const alpineFile = createRequire(import.meta.url).resolve("alpinejs/dist/cdn.min.js");

// Prototype JS may run, but can't reach the network or any origin's storage (engineering.md §6.5).
const BASE_HEADERS = {
  "content-security-policy": "sandbox allow-scripts; connect-src 'none'",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

/** Per-launch key for one project and context, so prototype URLs can't be guessed or listed. */
export function viewKey(secret: string, projectId: string, context: string): string {
  return createHmac("sha256", secret)
    .update(`${projectId}/${context}`)
    .digest("base64url")
    .slice(0, 22);
}

export interface ProtoDeps {
  secret: string;
  /** Project root for a registered project id. */
  projectRoot: (projectId: string) => string | undefined;
  /** The project's Tailwind CSS for the given HTML. */
  css: (projectRoot: string, html: readonly string[]) => Promise<string>;
}

const send = (res: ServerResponse, status: number, type: string, body: string | Buffer): void => {
  res.writeHead(status, { ...BASE_HEADERS, "content-type": type });
  res.end(body);
};

async function readTwin(twinRoot: string, rel: string): Promise<Buffer | undefined> {
  try {
    return await readFile(await resolveTwinPath(twinRoot, rel));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/**
 * The prototype port: `/p/<projectId>/<context>/<viewKey>/<screen-id>` renders a screen and
 * `…/<viewKey>/assets/<path>` serves an asset. Links and asset paths in screens are relative,
 * so they resolve under the same key.
 */
export function protoHandler(deps: ProtoDeps) {
  return async (req: IncomingMessage, res: ServerResponse, port: number): Promise<void> => {
    // DNS rebinding would otherwise let any website read prototypes (engineering.md §6.2).
    if (req.headers.host !== `127.0.0.1:${port}` || req.method !== "GET")
      return send(res, 403, "text/plain", "Forbidden");
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === ALPINE_PATH)
      return send(res, 200, TYPES[".js"] as string, await readFile(alpineFile));

    const m = /^\/p\/([0-9a-f]{12})\/([^/]+)\/([\w-]{22})\/(.+)$/.exec(path);
    const [, projectId = "", context = "", key = "", rest = ""] = m ?? [];
    const expected = Buffer.from(viewKey(deps.secret, projectId, context));
    const root = deps.projectRoot(projectId);
    // Only `current` so far; `v<N>` and round branches come with versions and rounds.
    if (!m || context !== "current" || !root || !timingSafeEqual(Buffer.from(key), expected))
      return send(res, 404, "text/plain", "Not found");

    const twinRoot = join(root, "kostprobe", "twin");
    try {
      if (rest.startsWith("assets/")) {
        const body = await readTwin(twinRoot, rest);
        if (!body) return send(res, 404, "text/plain", "Not found");
        return send(
          res,
          200,
          TYPES[extname(rest).toLowerCase()] ?? "application/octet-stream",
          body,
        );
      }
      const { html } = await renderScreen(
        async (rel) => (await readTwin(twinRoot, rel))?.toString("utf8"),
        decodeURIComponent(rest),
        { css: (h) => deps.css(root, h), alpineSrc: ALPINE_PATH },
      );
      return send(res, 200, TYPES[".html"] as string, html);
    } catch (e) {
      if (!(e instanceof KpError)) throw e;
      // Shown inside the review UI's frame, so say what's wrong and what to do.
      return send(
        res,
        e.code === "E_NOT_FOUND" ? 404 : 422,
        "text/plain; charset=utf-8",
        `${e.code}: ${e.message}\n${e.hint}\n`,
      );
    }
  };
}
