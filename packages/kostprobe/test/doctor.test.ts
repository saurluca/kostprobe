import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Daemon, startDaemon } from "../src/daemon/server.ts";
import { doctor, nodeOk } from "../src/doctor.ts";
import { lockfilePath } from "../src/shim/daemon-client.ts";

const FIXTURE = join(import.meta.dirname, "../../../fixtures/tw4-latest");
const posix = process.platform !== "win32";
let daemon: Daemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

async function runDoctor(root: string, home: string, node = "22.12.0") {
  let out = "";
  const code = await doctor(
    root,
    home,
    (s) => {
      out += s;
    },
    node,
  );
  return { code, out };
}

describe("nodeOk", () => {
  it("needs 22.12 or newer", () => {
    expect(["22.12.0", "22.20.1", "24.0.0"].map(nodeOk)).toEqual([true, true, true]);
    expect(["22.11.9", "20.19.0"].map(nodeOk)).toEqual([false, false]);
  });
});

describe("doctor", () => {
  it("passes on a Tailwind project with no daemon", async () => {
    const home = await mkdtemp(join(tmpdir(), "kp-doc-"));
    const r = await runDoctor(FIXTURE, home);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(
      /✓ Node 22\.12\.0\n✓ tailwindcss 4\.\d+\.\d+, CSS entry src\/app\.css\n✓ daemon not running/,
    );
  });

  it("reports a running daemon and its lockfile mode", async () => {
    const home = await mkdtemp(join(tmpdir(), "kp-doc-"));
    daemon = await startDaemon({ home, version: "1.2.3" });
    const r = await runDoctor(FIXTURE, home);
    expect(r.out).toContain(`✓ daemon 1.2.3 on 127.0.0.1:${daemon.lock.port}`);
    if (posix) expect(r.out).toContain("✓ lockfile mode 600");
    expect(r.code).toBe(0);
  });

  it("fails with hints for old Node, no Tailwind and a stale, readable lockfile", async () => {
    const home = await mkdtemp(join(tmpdir(), "kp-doc-"));
    const sample = join(import.meta.dirname, "formats/v1/lockfile.json");
    // Port 1 never answers, so the lockfile is stale.
    const lock = { ...JSON.parse(await readFile(sample, "utf8")), port: 1 };
    await writeFile(lockfilePath(home), JSON.stringify(lock));
    await chmod(lockfilePath(home), 0o644);
    const r = await runDoctor(home, home, "20.0.0");
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ Node 20.0.0 is too old");
    expect(r.out).toContain("✗ E_TAILWIND");
    expect(r.out).toContain("does not answer");
    if (posix) expect(r.out).toContain("✗ lockfile mode is 644");
  });
});
