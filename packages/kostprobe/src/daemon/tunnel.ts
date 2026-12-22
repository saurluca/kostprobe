import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { KpError } from "../errors.ts";

// Pinned for the download fallback; checksums from the release notes on GitHub.
const VERSION = "2026.12.2";
const SHA256: Record<string, string> = {
  "linux-x64": "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2",
  "linux-arm64": "4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947",
};
// Measured Dec 2026: a new name resolves 10–15 s after cloudflared registers, and a lookup before
// that is cached as NXDOMAIN for about 60 s. So wait first, then probe, within a generous deadline.
const SETTLE_MS = 15_000;
const START_MS = 90_000;
const URL_RE = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/;

export interface Tunnel {
  /** Public origin, e.g. `https://abc-def.trycloudflare.com`. */
  url: string;
  close: () => void;
}

const fail = (message: string): KpError =>
  new KpError(
    "E_TUNNEL",
    message,
    "Check that this machine can reach trycloudflare.com, or unset KOSTPROBE_TUNNEL to stay local.",
  );

/** `cloudflared` from KOSTPROBE_CLOUDFLARED, PATH or `<home>/bin`, without downloading. */
export function findCloudflared(home: string, env = process.env): string | undefined {
  if (env.KOSTPROBE_CLOUDFLARED) return env.KOSTPROBE_CLOUDFLARED;
  const name = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const dirs = [...(env.PATH ?? "").split(delimiter).filter(Boolean), join(home, "bin")];
  return dirs.map((d) => join(d, name)).find((p) => existsSync(p));
}

/** Find `cloudflared`, or download the pinned Linux build into `<home>/bin` and verify it. */
export async function ensureCloudflared(home: string, fetchImpl = fetch): Promise<string> {
  const found = findCloudflared(home);
  if (found) return found;
  const key = `${process.platform}-${process.arch}`;
  const sum = SHA256[key];
  if (!sum)
    throw new KpError(
      "E_TUNNEL",
      `No cloudflared on PATH, and kostprobe can't download it for ${key}.`,
      "Install cloudflared (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).",
    );
  const arch = process.arch === "x64" ? "amd64" : "arm64";
  const url = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-linux-${arch}`;
  const res = await fetchImpl(url).catch(() => undefined);
  if (!res?.ok) throw fail(`Downloading cloudflared failed (${res?.status ?? "offline"}).`);
  const body = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(body).digest("hex") !== sum)
    throw fail("The downloaded cloudflared doesn't match its pinned checksum.");
  const dir = join(home, "bin");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `cloudflared.${process.pid}.tmp`);
  await writeFile(tmp, body, { mode: 0o700 });
  await chmod(tmp, 0o700);
  await rename(tmp, join(dir, "cloudflared"));
  return join(dir, "cloudflared");
}

/** Any HTTP answer counts: the name resolves and Cloudflare routes it to us. */
const answers = (url: string): Promise<boolean> =>
  fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5000) }).then(
    () => true,
    () => false,
  );

export interface TunnelOptions {
  timeoutMs?: number;
  /** Wait this long after cloudflared registers before the first lookup. */
  settleMs?: number;
  /** Pause between probes. */
  retryMs?: number;
  /** Whether the public URL answers yet; tests replace it. */
  reachable?: (url: string) => Promise<boolean>;
}

/**
 * Open a Cloudflare quick tunnel to `127.0.0.1:<port>`. Resolves once cloudflared has registered
 * a connection and the URL answers. Handing it out earlier gets the owner a cached DNS failure.
 */
export async function openTunnel(
  bin: string,
  port: number,
  {
    timeoutMs = START_MS,
    settleMs = SETTLE_MS,
    retryMs = 3000,
    reachable = answers,
  }: TunnelOptions = {},
): Promise<Tunnel> {
  const deadline = Date.now() + timeoutMs;
  const child = spawn(bin, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  const close = (): void => void child.kill();
  const timeout = fail(`cloudflared gave no working tunnel within ${timeoutMs / 1000} s.`);
  const url = await new Promise<string>((ok, ko) => {
    let found: string | undefined;
    let registered = false;
    let log = "";
    const timer = setTimeout(() => ko(timeout), timeoutMs);
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      log = (log + chunk).slice(-2000);
      found ??= URL_RE.exec(log)?.[0];
      registered ||= log.includes("Registered tunnel connection");
      if (found && registered) {
        clearTimeout(timer);
        ok(found);
      }
    });
    const died = (why: string): void => {
      clearTimeout(timer);
      ko(fail(`cloudflared ${why} before the tunnel was up. Last output: ${log.slice(-300)}`));
    };
    child.once("error", (e) => died(`failed to start (${e.message})`));
    child.once("exit", (code) => died(`exited with ${code}`));
  }).catch((e: unknown) => {
    close();
    throw e;
  });
  await new Promise((r) => setTimeout(r, settleMs));
  while (!(await reachable(url))) {
    if (Date.now() > deadline) {
      close();
      throw timeout;
    }
    await new Promise((r) => setTimeout(r, retryMs));
  }
  return { url, close };
}

/** `DaemonOptions.tunnel` for tunnel mode: finds or downloads cloudflared once for both ports. */
export function tunnelOpener(home: string): (port: number) => Promise<Tunnel> {
  let bin: Promise<string> | undefined;
  return async (port) => {
    bin ??= ensureCloudflared(home);
    return openTunnel(await bin, port);
  };
}
