import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

// Built package: dist/ui next to the bundle. Source checkout (tests, dev): packages/ui/dist.
const CANDIDATES = ["./ui/", "../../../ui/dist/"].map((p) =>
  fileURLToPath(new URL(p, import.meta.url)),
);

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/**
 * Serve the review UI for `/`, `/r/*`, `/taste` and `/assets/*` (spec §4; no token needed).
 * Returns false for any other path. The UI may frame only the prototype origin; it never runs
 * inline script, so a stray injection can't read the token from sessionStorage.
 */
export async function serveUi(
  res: ServerResponse,
  path: string,
  protoOrigin: string,
  dir = CANDIDATES.find((d) => existsSync(`${d}index.html`)),
): Promise<boolean> {
  const asset = /^\/assets\/[\w-]+(\.[a-z0-9]+)$/.exec(path); // Vite's hashed names; no traversal.
  const page = path === "/" || path === "/taste" || /^\/r\/[^/]+\/[^/]+\/?$/.test(path);
  if (!asset && !page) return false;
  const headers = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      `frame-src ${protoOrigin}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; "),
  };
  const type = asset ? TYPES[asset[1] ?? ""] : "text/html; charset=utf-8";
  const body =
    dir && type
      ? await readFile(`${dir}${asset ? path.slice(1) : "index.html"}`).catch(() => undefined)
      : undefined;
  if (!body || !type) {
    res.writeHead(asset ? 404 : 503, { ...headers, "content-type": "text/plain; charset=utf-8" });
    res.end(asset ? "Not found" : "The review UI isn't built. Run `bun run build`.");
    return true;
  }
  res.writeHead(200, {
    ...headers,
    "content-type": type,
    // Hashed assets never change; the page must, so the newest assets load after an update.
    "cache-control": asset ? "public, max-age=31536000, immutable" : "no-store",
  });
  res.end(body);
  return true;
}
