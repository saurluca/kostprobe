import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { ASSETS_CONFIG, COMPATIBILITY_DATE } from "../src/deploy.ts";

/** A local Cloudflare account with the share Worker connected, for end-to-end tests. */
export interface LocalCloudflare {
  /** Stand-in for `https://api.cloudflare.com/client/v4` (`KOSTPROBE_CLOUDFLARE_API`). */
  apiBase: string;
  /** Where the Worker answers, like `https://kostprobe.<sub>.workers.dev`. */
  workerUrl: string;
  /** Asset hashes uploaded so far, in order (to check dedupe). */
  uploaded: string[];
  close(): Promise<void>;
}

const ok = (result: unknown) => JSON.stringify({ success: true, errors: [], result });

async function formData(req: IncomingMessage, url: URL): Promise<FormData> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers({ "content-type": req.headers["content-type"] ?? "" });
  return new Request(url, { method: "POST", headers, body: Buffer.concat(chunks) }).formData();
}

/**
 * Miniflare runs the Worker with the bindings `kostprobe connect` sets (`DB`, `OWNER_SECRET`), and
 * a fake REST API takes the uploads `share_round` makes (assets session, bucket upload, script
 * PUT), then reloads Miniflare with the uploaded script and assets. Only those endpoints exist.
 */
export async function startLocalCloudflare(o: {
  dir: string;
  script: string;
  ownerSecret: string;
}): Promise<LocalCloudflare> {
  const { run_worker_first, ...assetConfig } = ASSETS_CONFIG;
  // Miniflare 5 takes a new config shape; the v4 one maps 1:1 to what `kostprobe connect` sets.
  const options = (script: string, assets: string, port = 0) =>
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port,
      // On disk, so the votes survive the reload after each deploy.
      resourcePersistencePath: join(o.dir, "state"),
      modules: [{ type: "ESModule" as const, path: "worker.js", contents: script }],
      compatibilityDate: COMPATIBILITY_DATE,
      d1Databases: ["DB"],
      bindings: { OWNER_SECRET: o.ownerSecret },
      assets: {
        directory: assets,
        binding: "ASSETS",
        routerConfig: {
          has_user_worker: true,
          invoke_user_worker_ahead_of_assets: run_worker_first,
        },
        assetConfig,
      },
    });
  let deploys = 0;
  const assetsDir = () => join(o.dir, `assets-${deploys}`);
  await mkdir(assetsDir(), { recursive: true });
  const mf = new Miniflare(options(o.script, assetsDir()));
  const workerUrl = (await mf.ready).origin;

  const store = new Map<string, Buffer>();
  let manifest: Record<string, { hash: string }> = {};
  const uploaded: string[] = [];

  const api = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const reply = (status: number, body: string) =>
      res.writeHead(status, { "content-type": "application/json" }).end(body);
    void (async () => {
      if (req.headers.authorization === undefined) return reply(401, ok(null));
      const path = url.pathname;
      if (req.method === "POST" && path.endsWith("/assets-upload-session")) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        manifest = (JSON.parse(Buffer.concat(chunks).toString()) as { manifest: typeof manifest })
          .manifest;
        const missing = [...new Set(Object.values(manifest).map((m) => m.hash))].filter(
          (h) => !store.has(h),
        );
        return reply(200, ok({ jwt: "session", buckets: missing.length ? [missing] : [] }));
      }
      if (req.method === "POST" && path.endsWith("/workers/assets/upload")) {
        for (const [hash, value] of await formData(req, url)) {
          store.set(hash, Buffer.from(await (value as Blob).text(), "base64"));
          uploaded.push(hash);
        }
        return reply(201, ok({ jwt: "complete" }));
      }
      if (req.method === "PUT" && /\/workers\/scripts\/[\w-]+$/.test(path)) {
        const form = await formData(req, url);
        const meta = JSON.parse(await (form.get("metadata") as Blob).text()) as {
          main_module: string;
        };
        const script = await (form.get(meta.main_module) as Blob).text();
        deploys++;
        for (const [p, { hash }] of Object.entries(manifest)) {
          const file = join(assetsDir(), ...p.split("/"));
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, store.get(hash) ?? Buffer.alloc(0));
        }
        await mkdir(assetsDir(), { recursive: true });
        await mf.setOptions(options(script, assetsDir(), Number(new URL(workerUrl).port)));
        return reply(200, ok({}));
      }
      reply(404, JSON.stringify({ success: false, errors: [{ message: "not faked" }] }));
    })().catch((e: unknown) =>
      reply(500, JSON.stringify({ success: false, errors: [{ message: String(e) }] })),
    );
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const { port } = api.address() as AddressInfo;

  return {
    apiBase: `http://127.0.0.1:${port}/client/v4`,
    workerUrl,
    uploaded,
    async close() {
      api.closeAllConnections();
      await new Promise((r) => api.close(r));
      await mf.dispose();
      await rm(o.dir, { recursive: true, force: true });
    },
  };
}
