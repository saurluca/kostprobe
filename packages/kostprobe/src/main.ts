import { spawn } from "node:child_process";
import { kostprobeHome } from "./home.ts";
import { daemonUrl, ensureDaemon, spawnDaemon } from "./shim/daemon-client.ts";
import { VERSION } from "./version.ts";

const USAGE = `kostprobe ${VERSION}

Usage: kostprobe <command>

Commands:
  mcp             run the stdio MCP server (what MCP configs call)
  daemon          run the daemon in the foreground (debugging)
  init [--lean] [--yes]
                  set up kostprobe/ in this project (--lean: gitignore history blobs,
                  --yes: apply the AGENTS.md change without asking)
  connect cloudflare
                  store the Cloudflare API token (CLOUDFLARE_API_TOKEN, else asked) and set up
                  the share Worker and its D1 database; safe to re-run
  doctor          check Node, Tailwind, the daemon and the browser
  open [--print]  start the daemon if needed and open the review UI (--print: only print the URL)
  --version       print the version
`;

export interface Io {
  env: NodeJS.ProcessEnv;
  /** Path of the CLI entry, used to spawn `kostprobe daemon`. */
  cliPath: string;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Project directory for `init` and `doctor`; default process.cwd(). */
  cwd?: string;
  /** Asks a y/N question. Set only when stdin is a TTY. */
  ask?: (question: string) => Promise<boolean>;
  /** Asks for a secret without echoing it. Set only when stdin is a TTY. */
  secret?: (question: string) => Promise<string>;
}

/** Runs one CLI command and returns its exit code. */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  const home = kostprobeHome(io.env);
  switch (cmd) {
    case "--version":
    case "-v":
      io.out(`${VERSION}\n`);
      return 0;
    case undefined:
    case "--help":
    case "-h":
      io.out(USAGE);
      return 0;
    case "mcp": {
      const [{ createShim, httpForward }, { serveStdio }] = await Promise.all([
        import("./shim/mcp.ts"),
        import("@modelcontextprotocol/server/stdio"),
      ]);
      const forward = httpForward(() =>
        ensureDaemon({ home, version: VERSION, start: () => spawnDaemon(home, io.cliPath) }),
      );
      // Runs until the client closes stdin.
      serveStdio(() => createShim({ version: VERSION, forward, cwd: process.cwd() }));
      return 0;
    }
    case "daemon": {
      // Lazy, so `mcp` and `open` start fast (engineering.md §2).
      const { startApp } = await import("./daemon/app.ts");
      const { tunnelOpener } = await import("./daemon/tunnel.ts");
      const d = await startApp({
        home,
        version: VERSION,
        // Tunnel mode for remote sessions, where the owner can't reach this machine's 127.0.0.1.
        ...(io.env.KOSTPROBE_TUNNEL === "1" && { tunnel: tunnelOpener(home) }),
        // A local stand-in for the Cloudflare API (tests, `wrangler dev`); never needed in normal use.
        share: { apiBase: process.env.KOSTPROBE_CLOUDFLARE_API || undefined },
      });
      for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => void d.close());
      io.err(`kostprobe daemon ${VERSION} on ${daemonUrl(d.lock, "/")} (pid ${d.lock.pid})\n`);
      await d.closed;
      return 0;
    }
    case "open": {
      const lock = await ensureDaemon({
        home,
        version: VERSION,
        start: () => spawnDaemon(home, io.cliPath),
      });
      const url = daemonUrl(lock, `/#t=${lock.token}`);
      io.out(`${url}\n`);
      if (!rest.includes("--print")) openBrowser(url);
      return 0;
    }
    case "init": {
      const { init } = await import("./init.ts");
      await init({
        root: io.cwd ?? process.cwd(),
        env: io.env,
        lean: rest.includes("--lean"),
        cliPath: io.cliPath,
        yes: rest.includes("--yes"),
        ask: io.ask,
        out: io.out,
      });
      return 0;
    }
    case "connect": {
      if (rest[0] !== "cloudflare") {
        io.err(
          rest[0] === "vercel"
            ? "kostprobe connect vercel is not available yet; use cloudflare.\n"
            : `Usage: kostprobe connect cloudflare\n`,
        );
        return 2;
      }
      const { connectCloudflare } = await import("./connect.ts");
      await connectCloudflare({ home, env: io.env, out: io.out, err: io.err, secret: io.secret });
      return 0;
    }
    case "doctor": {
      const { doctor } = await import("./doctor.ts");
      return doctor(io.cwd ?? process.cwd(), home, io.out);
    }
    default:
      io.err(`Unknown command: ${cmd}\n\n${USAGE}`);
      return 2;
  }
}

function openBrowser(url: string): void {
  const [bin, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", '""', url]]
        : ["xdg-open", [url]];
  spawn(bin, args, { detached: true, stdio: "ignore" }).unref();
}
