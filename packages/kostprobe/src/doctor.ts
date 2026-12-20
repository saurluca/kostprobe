import { stat } from "node:fs/promises";
import { KpError } from "./errors.ts";
import { lockfilePath, probe, readLockfile } from "./shim/daemon-client.ts";
import { detectTailwind } from "./tailwind/detect.ts";

interface Check {
  ok: boolean;
  line: string;
  hint?: string;
}

/** Node ≥ 22.12 (package.json `engines`). */
export function nodeOk(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 12);
}

async function checks(root: string, home: string, nodeVersion: string): Promise<Check[]> {
  const out: Check[] = [
    nodeOk(nodeVersion)
      ? { ok: true, line: `Node ${nodeVersion}` }
      : { ok: false, line: `Node ${nodeVersion} is too old`, hint: "Install Node 22.12 or newer." },
  ];

  try {
    const tw = await detectTailwind(root);
    out.push({ ok: true, line: `tailwindcss ${tw.version}, CSS entry ${tw.css}` });
  } catch (e) {
    if (!(e instanceof KpError)) throw e;
    out.push({ ok: false, line: `${e.code}: ${e.message}`, hint: e.hint });
  }

  const lock = await readLockfile(home);
  const health = lock && (await probe(lock));
  if (!lock) out.push({ ok: true, line: "daemon not running (it starts on demand)" });
  else if (health)
    out.push({
      ok: true,
      line: `daemon ${health.version} on 127.0.0.1:${lock.port} (pid ${lock.pid})`,
    });
  else
    out.push({
      ok: false,
      line: `daemon in ${lockfilePath(home)} does not answer`,
      hint: "Run `kostprobe open`; it replaces a stale lockfile.",
    });

  if (lock && process.platform !== "win32") {
    const mode = (await stat(lockfilePath(home))).mode & 0o777;
    out.push(
      mode & 0o077
        ? {
            ok: false,
            line: `lockfile mode is ${mode.toString(8)}, not 600`,
            hint: `Run \`chmod 600 ${lockfilePath(home)}\`.`,
          }
        : { ok: true, line: "lockfile mode 600" },
    );
  }
  return out;
}

/** `kostprobe doctor`: one ✓/✗ line per check. Returns the exit code. */
export async function doctor(
  root: string,
  home: string,
  out: (s: string) => void,
  nodeVersion = process.versions.node,
): Promise<number> {
  const results = await checks(root, home, nodeVersion);
  for (const c of results) out(`${c.ok ? "✓" : "✗"} ${c.line}\n${c.hint ? `  ${c.hint}\n` : ""}`);
  return results.every((c) => c.ok) ? 0 : 1;
}
