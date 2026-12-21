import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { KpError } from "./errors.ts";
import {
  CLOUDFLARE_TOKEN,
  type Keychain,
  osKeychain,
  readShareFile,
  type ShareTarget,
  storedToken,
  writeShareFile,
} from "./share-target.ts";

const API = "https://api.cloudflare.com/client/v4";
/** Worker script and D1 database name; one of each per Cloudflare account. */
export const WORKER_NAME = "kostprobe";
const D1_NAME = "kostprobe";
const COMPATIBILITY_DATE = "2026-12-01";
const MAIN_MODULE = "worker.js";
const TOKEN_HINT =
  "Create an API token at https://dash.cloudflare.com/profile/api-tokens with Account › Workers Scripts: Edit and Account › D1: Edit, set CLOUDFLARE_API_TOKEN to it and run `kostprobe connect cloudflare` again.";

export interface ConnectOptions {
  home: string;
  env: NodeJS.ProcessEnv;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Asks for a secret without echoing it. Set only when stdin is a TTY. */
  secret?: ((question: string) => Promise<string>) | undefined;
  keychain?: Keychain;
  /** The Worker module source; default: the bundle shipped next to the CLI. */
  script?: () => Promise<string>;
}

/** The Worker bundle shipped in the package (`dist/worker/worker.js`, built from packages/worker). */
export async function shippedWorker(): Promise<string> {
  const url = new URL("./worker/worker.js", import.meta.url);
  try {
    return await readFile(url, "utf8");
  } catch {
    throw new KpError(
      "E_NOT_FOUND",
      "This kostprobe build ships no share Worker.",
      "Reinstall kostprobe (npm i -D kostprobe@latest).",
    );
  }
}

/**
 * `kostprobe connect cloudflare`: provisions the share Worker and its D1 database once and stores the
 * token. Safe to re-run: it reuses the database, the owner secret and the stored token.
 */
export async function connectCloudflare(o: ConnectOptions): Promise<ShareTarget> {
  const keychain = o.keychain ?? osKeychain;
  const existing = await readShareFile(o.home);
  const apiToken =
    o.env.CLOUDFLARE_API_TOKEN?.trim() ||
    (existing && (await storedToken(existing, keychain))) ||
    (o.secret && (await o.secret("Cloudflare API token: ")).trim());
  if (!apiToken) throw new KpError("E_SHARE", "No Cloudflare API token given.", TOKEN_HINT);
  const cf = client(apiToken);

  const accounts = await cf(
    "GET",
    "/accounts",
    z.array(z.object({ id: z.string(), name: z.string() })),
  );
  const accountId = pickAccount(accounts, o.env.CLOUDFLARE_ACCOUNT_ID ?? existing?.accountId);
  const acc = `/accounts/${encodeURIComponent(accountId)}`;

  const sub = await cf(
    "GET",
    `${acc}/workers/subdomain`,
    z.object({ subdomain: z.string() }).nullable(),
    {
      missingOk: true,
    },
  );
  if (!sub?.subdomain)
    throw new KpError(
      "E_SHARE",
      "This Cloudflare account has no workers.dev subdomain yet.",
      "Open Workers & Pages in the Cloudflare dashboard once to choose one, then run `kostprobe connect cloudflare` again.",
    );

  const Db = z.object({ uuid: z.string(), name: z.string() });
  const found = await cf("GET", `${acc}/d1/database?name=${D1_NAME}`, z.array(Db));
  const db =
    found.find((d) => d.name === D1_NAME) ??
    (await cf("POST", `${acc}/d1/database`, Db, { json: { name: D1_NAME } }));

  const ownerSecret =
    existing?.accountId === accountId
      ? existing.ownerSecret
      : randomBytes(32).toString("base64url");
  const script = await (o.script ?? shippedWorker)();
  const form = new FormData();
  form.set(
    "metadata",
    new Blob(
      [
        JSON.stringify({
          main_module: MAIN_MODULE,
          compatibility_date: COMPATIBILITY_DATE,
          bindings: [
            { type: "d1", name: "DB", id: db.uuid },
            { type: "secret_text", name: "OWNER_SECRET", text: ownerSecret },
          ],
        }),
      ],
      { type: "application/json" },
    ),
  );
  form.set(MAIN_MODULE, new Blob([script], { type: "application/javascript+module" }), MAIN_MODULE);
  await cf("PUT", `${acc}/workers/scripts/${WORKER_NAME}`, z.unknown(), { body: form });
  await cf("POST", `${acc}/workers/scripts/${WORKER_NAME}/subdomain`, z.unknown(), {
    json: { enabled: true, previews_enabled: false },
  });

  let fileToken: string | undefined;
  try {
    await keychain.set(CLOUDFLARE_TOKEN, apiToken);
  } catch {
    fileToken = apiToken;
    o.err(
      `No OS keychain available; the token is stored in ${o.home} (share.json, mode 0600) instead.\n`,
    );
  }
  const workerUrl = `https://${WORKER_NAME}.${sub.subdomain}.workers.dev`;
  await writeShareFile(o.home, {
    schemaVersion: 1,
    adapter: "cloudflare",
    accountId,
    workerName: WORKER_NAME,
    workerUrl,
    d1DatabaseId: db.uuid,
    ownerSecret,
    ...(fileToken ? { apiToken: fileToken } : {}),
    connectedAt: new Date().toISOString(),
  });
  o.out(`Connected to Cloudflare. Share Worker: ${workerUrl}\n`);
  return {
    adapter: "cloudflare",
    accountId,
    workerName: WORKER_NAME,
    workerUrl,
    d1DatabaseId: db.uuid,
    ownerSecret,
    apiToken,
  };
}

function pickAccount(accounts: { id: string; name: string }[], wanted: string | undefined): string {
  const list = accounts.map((a) => `${a.id} (${a.name})`).join(", ");
  if (wanted) {
    if (accounts.some((a) => a.id === wanted)) return wanted;
    throw new KpError(
      "E_SHARE",
      `The API token has no access to account ${wanted}.`,
      `Set CLOUDFLARE_ACCOUNT_ID to one of: ${list || "none"}.`,
    );
  }
  const [only, ...more] = accounts;
  if (only && more.length === 0) return only.id;
  throw new KpError(
    "E_SHARE",
    accounts.length
      ? "The API token can access several accounts."
      : "The API token can access no account.",
    accounts.length ? `Set CLOUDFLARE_ACCOUNT_ID to one of: ${list}.` : TOKEN_HINT,
  );
}

const Envelope = z.object({
  success: z.boolean().optional(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string() })).optional(),
  result: z.unknown().optional(),
});

interface CallOptions {
  json?: unknown;
  body?: FormData;
  /** Parse null on 404 instead of failing. */
  missingOk?: boolean;
}

/** A Cloudflare API v4 client: every failure becomes `E_SHARE` with an actionable hint. */
function client(token: string) {
  return async function call<T>(
    method: string,
    path: string,
    result: z.ZodType<T>,
    opts: CallOptions = {},
  ): Promise<T> {
    const what = `Cloudflare API ${method} ${path.split("?")[0]}`;
    let res: Response;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(opts.json === undefined ? {} : { "content-type": "application/json" }),
        },
        body: opts.json === undefined ? (opts.body ?? null) : JSON.stringify(opts.json),
      });
    } catch (e) {
      throw new KpError(
        "E_SHARE",
        `${what} failed: ${(e as Error).message}`,
        "Check your internet connection and run `kostprobe connect cloudflare` again.",
      );
    }
    if (res.status === 401 || res.status === 403)
      throw new KpError(
        "E_SHARE",
        res.status === 401
          ? "Cloudflare rejected the API token."
          : `The API token lacks a permission (${what}).`,
        TOKEN_HINT,
      );
    // The schema of a missingOk call must accept null.
    if (res.status === 404 && opts.missingOk) return result.parse(null);
    const body = Envelope.safeParse(await res.json().catch(() => null));
    const parsed = body.success ? result.safeParse(body.data.result) : undefined;
    if (!res.ok || !body.success || body.data.success === false || !parsed?.success) {
      const detail = body.success ? body.data.errors?.map((e) => e.message).join("; ") : "";
      throw new KpError(
        "E_SHARE",
        `${what} failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}.`,
        "Check https://www.cloudflarestatus.com and run `kostprobe connect cloudflare` again.",
      );
    }
    return parsed.data;
  };
}
