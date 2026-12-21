import type { z } from "zod";
import { parse } from "../schema/parse.ts";
import { tools } from "../schema/tools.ts";
import { checkTwinPath } from "./files.ts";
import { findProject } from "./project.ts";
import { createRounds } from "./rounds.ts";
import { createScreenshot } from "./screenshot.ts";
import { type Daemon, type DaemonOptions, startDaemon, type ToolHandler } from "./server.ts";
import { createShares, type ShareOptions } from "./share.ts";
import { createTaste } from "./taste.ts";
import { twinRead, twinWrite } from "./twin.ts";

type ToolName = keyof typeof tools;
type Impl<T extends ToolName> = (
  root: string,
  input: z.infer<(typeof tools)[T]["input"]>,
) => Promise<z.infer<(typeof tools)[T]["output"]>>;

/** Every `path` and `paths` entry anywhere in the input is a twin path, else `E_PATH`. */
export function assertPaths(v: unknown): void {
  if (Array.isArray(v)) {
    for (const x of v) assertPaths(x);
    return;
  }
  if (typeof v !== "object" || v === null) return;
  for (const [k, val] of Object.entries(v)) {
    const paths = k === "path" ? [val] : k === "paths" && Array.isArray(val) ? val : undefined;
    for (const p of paths ?? []) if (typeof p === "string") checkTwinPath(p);
    if (!paths) assertPaths(val);
  }
}

/** Start the daemon with every implemented tool wired up. */
export async function startApp(
  opts: Omit<DaemonOptions, "handlers" | "api" | "openRounds"> & {
    /** Finds the browser for `screenshot`; tests pass one that finds none. */
    browser?: () => Promise<string | undefined>;
    /** Overrides for `share_round` and the vote poll; tests point them at fakes. */
    share?: Pick<ShareOptions, "keychain" | "script" | "apiBase" | "fetch" | "pollMs">;
  },
): Promise<Daemon> {
  const { browser, share, ...daemonOpts } = opts;
  let daemon: Daemon | undefined;
  // Requests only arrive once startDaemon has returned, so `daemon` is set by then.
  const rounds = createRounds(() => daemon as Daemon);
  const taste = createTaste(() => daemon as Daemon);
  const screenshot = createScreenshot(() => daemon as Daemon, browser);
  const shares = createShares({
    ...share,
    home: opts.home,
    css: (root, html) => (daemon as Daemon).css(root, html),
    addVotes: rounds.addVotes,
    setShare: rounds.setShare,
  });
  function tool<T extends ToolName>(name: T, impl: Impl<T>): ToolHandler {
    return async (args, projectRoot) => {
      assertPaths(args);
      // `tools[name]` is a union to tsc; parsing with it yields exactly this tool's input.
      const input = parse(tools[name].input, args, `${name} input`) as Parameters<Impl<T>>[1];
      const root = await findProject(projectRoot);
      // Set before any request can arrive: the token is unknown until startDaemon returns.
      await daemon?.registerProject(root);
      await rounds.track(root);
      return impl(root, input);
    };
  }
  daemon = await startDaemon({
    ...daemonOpts,
    handlers: {
      twin_read: tool("twin_read", twinRead),
      twin_write: tool("twin_write", twinWrite),
      start_round: tool("start_round", rounds.tools.start_round),
      await_feedback: tool("await_feedback", rounds.tools.await_feedback),
      cancel_round: tool("cancel_round", rounds.tools.cancel_round),
      get_round: tool("get_round", rounds.tools.get_round),
      list_rounds: tool("list_rounds", rounds.tools.list_rounds),
      merge_round: tool("merge_round", rounds.tools.merge_round),
      get_taste: tool("get_taste", taste.tools.get_taste),
      propose_rules: tool("propose_rules", taste.tools.propose_rules),
      screenshot: tool("screenshot", screenshot),
      share_round: tool("share_round", shares.tools.share_round),
    },
    api: async (req) => (await rounds.api(req)) ?? taste.api(req),
    openRounds: rounds.openRounds,
  });
  const stopPolling = shares.start();
  void daemon.closed.then(stopPolling);
  return daemon;
}
