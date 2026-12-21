import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeAtomic } from "./daemon/files.ts";
import { KpError } from "./errors.ts";
import type { ShareFile } from "./schema/files.ts";

/** Where `kostprobe connect` keeps what `share_round` needs (spec §7). Mode 0600. */
export const shareFilePath = (home: string): string => join(home, "share.json");

/** One secret per name in the OS keychain (service `kostprobe`). */
export interface Keychain {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
}

/** Keychain entry name of the Cloudflare API token. */
export const CLOUDFLARE_TOKEN = "cloudflare-api-token";

/** The OS keychain via @napi-rs/keyring, loaded lazily so other commands never load the native module. */
export const osKeychain: Keychain = {
  async get(name) {
    return (await entry(name)).getPassword();
  },
  async set(name, value) {
    await (await entry(name)).setPassword(value);
  },
};

async function entry(name: string) {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  // Never the kernel keyutils store on Linux: it forgets secrets on reboot. No Secret Service → file fallback.
  return new AsyncEntry("kostprobe", name, { linux: { store: "secret-service" } });
}

/** Everything a share upload and the vote poll need. */
export interface ShareTarget {
  adapter: "cloudflare";
  accountId: string;
  workerName: string;
  /** `https://<workerName>.<subdomain>.workers.dev`, no trailing slash. */
  workerUrl: string;
  d1DatabaseId: string;
  /** Bearer secret for `GET /api/votes`; bound to the Worker as `OWNER_SECRET`. */
  ownerSecret: string;
  /** Cloudflare API token, from the keychain or the file fallback. */
  apiToken: string;
}

/** Reads share.json, or null when it doesn't exist. */
export async function readShareFile(home: string): Promise<ShareFile | null> {
  try {
    return await readJson(shareFilePath(home), "share");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

export async function writeShareFile(home: string, file: ShareFile): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(home, 0o700);
  await writeAtomic(shareFilePath(home), `${JSON.stringify(file, null, 2)}\n`, 0o600);
}

/** The stored API token: the file fallback first, else the keychain. A keychain error counts as missing. */
export async function storedToken(file: ShareFile, keychain: Keychain): Promise<string | null> {
  return file.apiToken ?? (await keychain.get(CLOUDFLARE_TOKEN).catch(() => null));
}

const notConnected = (message: string) =>
  new KpError("E_NO_SHARE_ADAPTER", message, "Run `kostprobe connect cloudflare` once.");

/** The connected share host, or `E_NO_SHARE_ADAPTER` when `kostprobe connect` hasn't run (or its token is gone). */
export async function readShareTarget(
  home: string,
  keychain: Keychain = osKeychain,
): Promise<ShareTarget> {
  const file = await readShareFile(home);
  if (!file) throw notConnected("No share host is connected.");
  const apiToken = await storedToken(file, keychain);
  if (!apiToken) throw notConnected("The Cloudflare API token is missing from the keychain.");
  return {
    adapter: file.adapter,
    accountId: file.accountId,
    workerName: file.workerName,
    workerUrl: file.workerUrl,
    d1DatabaseId: file.d1DatabaseId,
    ownerSecret: file.ownerSecret,
    apiToken,
  };
}
