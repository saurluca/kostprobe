import { createHash } from "node:crypto";
import { extname } from "node:path";
import { z } from "zod";
import { ASSETS_CONFIG, COMPATIBILITY_DATE } from "../../../worker/src/deploy.ts";
import { KpError } from "../errors.ts";
import type { ShareTarget } from "../share-target.ts";
import { CONTENT_TYPES } from "./proto.ts";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const MAIN_MODULE = "worker.js";

/** One static asset of the Worker: a POSIX path starting with `/`, and its bytes. */
export interface AssetFile {
  path: string;
  data: Uint8Array;
}

/** An even-length hex hash of ≤ 32 characters, as the assets API wants; equal bytes, equal hash. */
export const assetHash = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex").slice(0, 32);

const Envelope = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ message: z.string() }).loose()).optional(),
  result: z.unknown(),
});
const Session = z.object({ jwt: z.string().min(1), buckets: z.array(z.array(z.string())) });
const Completion = z.object({ jwt: z.string().min(1).optional() }).loose();

async function api<T extends z.ZodType>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  shape: T,
): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new KpError(
      "E_SHARE",
      `Could not reach Cloudflare: ${e instanceof Error ? e.message : String(e)}`,
      "Check the network connection, then call share_round again.",
    );
  }
  const body = Envelope.safeParse(await res.json().catch(() => undefined));
  if (res.status === 401 || res.status === 403)
    throw new KpError(
      "E_SHARE",
      `Cloudflare rejected the API token (HTTP ${res.status}).`,
      "The token needs Account › Workers Scripts: Edit; run `kostprobe connect cloudflare` again with a valid one.",
    );
  if (!res.ok || !body.success || !body.data.success) {
    const why = body.success ? body.data.errors?.map((e) => e.message).join("; ") : undefined;
    throw new KpError(
      "E_SHARE",
      `Cloudflare upload failed (HTTP ${res.status}${why ? `: ${why}` : ""}).`,
      "Check https://www.cloudflarestatus.com, then call share_round again.",
    );
  }
  const result = shape.safeParse(body.data.result);
  if (!result.success)
    throw new KpError(
      "E_SHARE",
      "Unexpected reply from the Cloudflare API.",
      "Update kostprobe; the API may have changed.",
    );
  return result.data as z.infer<T>;
}

/**
 * Replace the Worker's whole asset set with `files` (spec §7 "Uploads") through the documented
 * direct-upload API: register the manifest, upload only the hashes Cloudflare doesn't have yet
 * (each distinct content once), then deploy `script` with the new assets. Bindings, vars and
 * secrets set up by `kostprobe connect` are kept.
 */
export async function deployAssets(
  target: Pick<ShareTarget, "accountId" | "workerName" | "apiToken">,
  files: readonly AssetFile[],
  script: string,
  {
    fetch: fetchFn = fetch,
    apiBase = CLOUDFLARE_API,
  }: { fetch?: typeof fetch; apiBase?: string } = {},
): Promise<{ uploaded: number }> {
  const base = `${apiBase}/accounts/${encodeURIComponent(target.accountId)}/workers`;
  const auth = { authorization: `Bearer ${target.apiToken}` };
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, AssetFile>();
  for (const f of files) {
    const hash = assetHash(f.data);
    manifest[f.path] = { hash, size: f.data.byteLength };
    byHash.set(hash, f);
  }

  const session = await api(
    fetchFn,
    `${base}/scripts/${target.workerName}/assets-upload-session`,
    {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ manifest }),
    },
    Session,
  );
  // With nothing to upload, the session token already completes the upload.
  let completion = session.jwt;
  let uploaded = 0;
  for (const bucket of session.buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const f = byHash.get(hash);
      if (!f) continue;
      const type = CONTENT_TYPES[extname(f.path).toLowerCase()] ?? "application/octet-stream";
      form.append(hash, new Blob([Buffer.from(f.data).toString("base64")], { type }), hash);
      uploaded++;
    }
    const done = await api(
      fetchFn,
      `${base}/assets/upload?base64=true`,
      { method: "POST", headers: { authorization: `Bearer ${session.jwt}` }, body: form },
      Completion,
    );
    if (done.jwt) completion = done.jwt;
  }

  const form = new FormData();
  const metadata = {
    main_module: MAIN_MODULE,
    compatibility_date: COMPATIBILITY_DATE,
    assets: { jwt: completion, config: ASSETS_CONFIG },
    bindings: [{ type: "assets", name: "ASSETS" }],
    // DB and OWNER_SECRET were set by `kostprobe connect`; keep them.
    keep_bindings: ["d1", "secret_text"],
  };
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append(
    MAIN_MODULE,
    new Blob([script], { type: "application/javascript+module" }),
    MAIN_MODULE,
  );
  await api(
    fetchFn,
    `${base}/scripts/${target.workerName}`,
    { method: "PUT", headers: auth, body: form },
    z.unknown(),
  );
  return { uploaded };
}
