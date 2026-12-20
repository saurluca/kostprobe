import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { KpError } from "../errors.ts";
import { Lockfile } from "../schema/files.ts";
import { Health, ShutdownReply } from "../schema/http.ts";

const START_TIMEOUT_MS = 5000;
const STALE_SPAWN_LOCK_MS = 10_000;
const POLL_MS = 100;

export const lockfilePath = (home: string): string => join(home, "daemon.json");
const spawnLockPath = (home: string): string => join(home, "daemon.lock");

export const daemonUrl = (lock: Lockfile, path: string): string =>
  `http://127.0.0.1:${lock.port}${path}`;

/** The lockfile, or undefined if it is missing or unreadable (a broken lockfile means "no daemon"). */
export async function readLockfile(home: string): Promise<Lockfile | undefined> {
  try {
    const r = Lockfile.safeParse(JSON.parse(await readFile(lockfilePath(home), "utf8")));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}

/** `/health` of the daemon a lockfile points to, or undefined if it isn't that daemon or isn't up. */
export async function probe(lock: Lockfile): Promise<Health | undefined> {
  try {
    const res = await fetch(daemonUrl(lock, "/health"), { signal: AbortSignal.timeout(1000) });
    const h = Health.safeParse(await res.json());
    // A pid mismatch means another process reuses the port.
    return h.success && h.data.pid === lock.pid ? h.data : undefined;
  } catch {
    return undefined;
  }
}

async function askShutdown(lock: Lockfile): Promise<boolean> {
  try {
    const res = await fetch(daemonUrl(lock, "/shutdown"), {
      method: "POST",
      headers: { authorization: `Bearer ${lock.token}` },
      signal: AbortSignal.timeout(1000),
    });
    return ShutdownReply.parse(await res.json()).deferred;
  } catch {
    return false; // It's gone or going; the loop below finds out.
  }
}

/** Start `kostprobe daemon` detached, logging to `<home>/daemon.log`. */
export function spawnDaemon(home: string, cliPath: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const log = openSync(join(home, "daemon.log"), "a", 0o600);
  spawn(process.execPath, [cliPath, "daemon"], {
    detached: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
  }).unref();
}

/** Create the spawn lock with O_EXCL. False if another shim holds a fresh one. */
async function takeSpawnLock(home: string): Promise<boolean> {
  const p = spawnLockPath(home);
  await mkdir(home, { recursive: true, mode: 0o700 }); // First run: the home may not exist yet.
  try {
    await (await open(p, "wx", 0o600)).close();
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const age = await stat(p).then(
    (s) => Date.now() - s.mtimeMs,
    () => 0,
  );
  if (age > STALE_SPAWN_LOCK_MS) await rm(p, { force: true }); // Its owner died; retry next loop.
  return false;
}

export interface EnsureOptions {
  home: string;
  version: string;
  /** Starts a daemon. Defaults to spawning `cliPath daemon` detached. */
  start: () => void;
  timeoutMs?: number;
}

/**
 * Find the user's daemon, or start one (spec §4 start-up). Safe to race: the O_EXCL spawn lock
 * lets only one caller start a daemon; the others wait for its lockfile.
 */
export async function ensureDaemon(opts: EnsureOptions): Promise<Lockfile> {
  const deadline = Date.now() + (opts.timeoutMs ?? START_TIMEOUT_MS);
  let askedRestart = false;
  while (Date.now() < deadline) {
    const lock = await readLockfile(opts.home);
    const health = lock && (await probe(lock));
    if (lock && health) {
      if (health.version === opts.version) return lock;
      // Version skew: ask once; while the daemon defers (a round is open) keep using it.
      if (!askedRestart) {
        askedRestart = true;
        if (await askShutdown(lock)) return lock;
      }
    } else if (await takeSpawnLock(opts.home)) {
      try {
        opts.start();
        const started = await waitForDaemon(opts.home, opts.version, deadline);
        if (started) return started;
      } finally {
        await rm(spawnLockPath(opts.home), { force: true });
      }
    }
    await sleep(POLL_MS);
  }
  throw new KpError(
    "E_DAEMON",
    "The kostprobe daemon did not start within 5 s.",
    `Run \`kostprobe doctor\`, and check ${join(opts.home, "daemon.log")}.`,
  );
}

async function waitForDaemon(
  home: string,
  version: string,
  deadline: number,
): Promise<Lockfile | undefined> {
  while (Date.now() < deadline) {
    const lock = await readLockfile(home);
    if (lock?.version === version && (await probe(lock))) return lock;
    await sleep(POLL_MS);
  }
  return undefined;
}
