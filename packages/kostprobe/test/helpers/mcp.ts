import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { startApp } from "../../src/daemon/app.ts";
import type { Daemon } from "../../src/daemon/server.ts";
import { createShim, httpForward } from "../../src/shim/mcp.ts";

export const CONFIG = {
  schemaVersion: 1,
  css: { css: "src/app.css" },
  tailwind: "auto",
  viewport: { width: 390, height: 844 },
  bootstrap: "grow",
};

export interface Harness {
  client: Client;
  daemon: Daemon;
  /** The daemon's KOSTPROBE_HOME (temp). */
  home: string;
  /** A project with kostprobe/config.json; the shim's cwd. */
  root: string;
  put: (rel: string, body: string) => Promise<void>;
  call: (name: string, args?: Record<string, unknown>) => ReturnType<Client["callTool"]>;
  close: () => Promise<void>;
}

/** A real daemon (temp home, port 0) behind the shim, talking MCP over an in-memory pair. */
export async function harness(
  opts: Pick<Parameters<typeof startApp>[0], "browser" | "share"> & { config?: boolean } = {},
): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "kp-proj-"));
  const put = async (rel: string, body: string) => {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), body);
  };
  if (opts.config !== false) await put("kostprobe/config.json", JSON.stringify(CONFIG));
  const home = await mkdtemp(join(tmpdir(), "kp-home-"));
  const daemon = await startApp({
    home,
    version: "1.0.0",
    ...(opts.browser && { browser: opts.browser }),
    ...(opts.share && { share: opts.share }),
  });
  const server = createShim({
    version: "1.0.0",
    cwd: root,
    forward: httpForward(async () => daemon.lock),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    client,
    daemon,
    home,
    root,
    put,
    call: (name, args = {}) => client.callTool({ name, arguments: args }),
    async close() {
      await client.close();
      await daemon.close();
    },
  };
}
