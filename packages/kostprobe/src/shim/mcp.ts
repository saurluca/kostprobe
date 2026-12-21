import { fileURLToPath } from "node:url";
import type {
  CallToolResult,
  ServerContext,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/server";
import { KpError } from "../errors.ts";
import { RpcReply } from "../schema/http.ts";
import { tools } from "../schema/tools.ts";

export type ToolName = keyof typeof tools;
/** Sends one tool call to the daemon's `/rpc`. */
export type Forward = (tool: ToolName, args: unknown, projectRoot: string) => Promise<RpcReply>;

const PROGRESS_MS = 5000;

// Key rules first: some clients keep only the first 512 characters.
export const INSTRUCTIONS = `Kostprobe shows the human 1–3 clickable prototype options and learns their taste.
Rules: 1. Call get_taste before designing UI and follow it. 2. Prototypes live in the twin (kostprobe/twin/): read it with twin_read, change it with twin_write. 3. To get a decision, call start_round, give the human the url, then call await_feedback until status is not "pending". 4. Never invent feedback.
Details:
- Twin files are HTML with Tailwind classes from the project's theme. Screens are screens/<id>.html (body content only), blocks are blocks/<id>.html used as <kp-block name="id">, links between screens are <a href="kp:screen/<id>">. Assets go under assets/.
- No <script> and no on*= handlers; use Alpine (x-data, x-show, x-on) for state.
- Avoid arbitrary values such as p-[13px]; use theme tokens.
- start_round items are a, b, c; each has a bet (the hypothesis it tests) and the files it changes. The current version is always shown as the reference.
- await_feedback waits at most 45 s. On "pending", call it again; partial shows what the human has done so far.
- Errors carry { code, message, hint }; the hint says what to do next.
- Every tool accepts projectRoot; by default the project is found from the client's root or the working directory (nearest kostprobe/config.json).`;

/**
 * Advertise the Zod schema but let every value through: the daemon validates (it is the trust
 * boundary) and answers with our error codes (`E_PATH`, `E_SCHEMA`), which the SDK's own
 * validation can't produce.
 */
function advertiseOnly(schema: StandardSchemaWithJSON): StandardSchemaWithJSON {
  return {
    "~standard": { ...schema["~standard"], validate: (value: unknown) => ({ value }) },
  };
}

const SUMMARIES: Partial<Record<ToolName, (r: Record<string, unknown>) => string>> = {
  start_round: (r) =>
    `Round ${String(r.roundId)} is open. Give the human this URL: ${String(r.url)}. Then call await_feedback.`,
  await_feedback: (r) =>
    r.status === "pending"
      ? "Still pending: call await_feedback again."
      : `Round ${String(r.status)}.`,
  twin_write: (r) => `Twin at version ${String(r.version)}.`,
  share_round: (r) => `Shared until ${String(r.expiresAt)}: ${String(r.url)}`,
  screenshot: (r) => `Screenshot, ${String(r.width)}×${String(r.height)} px PNG.`,
};

function errorResult(e: { code: string; message: string; hint: string }): CallToolResult {
  const error = { code: e.code, message: e.message, hint: e.hint };
  return {
    isError: true,
    content: [{ type: "text", text: `${e.code}: ${e.message}\n${e.hint}` }],
    structuredContent: error,
  };
}

/** The base directory for project lookup: the client's first root, else the shim's cwd. */
async function firstRoot(server: McpServer, cwd: string): Promise<string> {
  // `roots/list` exists only on 2025-era connections (and only if the client has roots); the
  // 2026 era has no server→client requests, so there we fall back to the cwd.
  try {
    if (!server.server.getClientCapabilities()?.roots) return cwd;
    const { roots } = await server.server.listRoots(undefined, { timeout: 2000 });
    const uri = roots[0]?.uri;
    return uri?.startsWith("file:") ? fileURLToPath(uri) : cwd;
  } catch {
    return cwd;
  }
}

export interface ShimOptions {
  version: string;
  forward: Forward;
  cwd: string;
}

/** Tools whose schema is fixed but whose daemon handler lands later (plan.md P3-3). */
const PLANNED: ReadonlySet<ToolName> = new Set(["check"]);
/** The tools the shim lists: every tool in `schema/tools.ts` that the daemon implements. */
export const LISTED = (Object.keys(tools) as ToolName[]).filter((n) => !PLANNED.has(n));

/** The MCP server: every listed tool, each forwarded to the daemon. */
export function createShim(opts: ShimOptions): McpServer {
  const server = new McpServer(
    { name: "kostprobe", version: opts.version },
    { instructions: INSTRUCTIONS },
  );
  for (const name of LISTED) {
    const t = tools[name];
    server.registerTool(
      name,
      { inputSchema: advertiseOnly(t.input), outputSchema: t.output },
      async (args: unknown, ctx: ServerContext): Promise<CallToolResult> => {
        const given = (args as { projectRoot?: unknown } | undefined)?.projectRoot;
        const root = typeof given === "string" ? given : await firstRoot(server, opts.cwd);
        const stop = progress(name, args, ctx);
        try {
          const reply = await opts.forward(name, args, root);
          if (!reply.ok) return errorResult(reply.error);
          // `screenshot` sends its PNG as base64 `png`; MCP carries it as image content (spec §3).
          const { png, ...r } = reply.result as Record<string, unknown>;
          return {
            content: [
              ...(typeof png === "string"
                ? [{ type: "image" as const, data: png, mimeType: "image/png" }]
                : []),
              {
                type: "text",
                text: `${SUMMARIES[name]?.(r) ?? `${name} done.`}\n${JSON.stringify(r)}`,
              },
            ],
            structuredContent: r,
          };
        } catch (e) {
          if (e instanceof KpError) return errorResult(e);
          throw e;
        } finally {
          stop();
        }
      },
    );
  }
  return server;
}

/** While `await_feedback` waits, tell the client every few seconds that we're alive. */
function progress(tool: ToolName, args: unknown, ctx: ServerContext): () => void {
  const token = ctx.mcpReq._meta?.progressToken;
  if (tool !== "await_feedback" || token === undefined) return () => {};
  const wait = (args as { maxWaitSeconds?: unknown } | undefined)?.maxWaitSeconds;
  const total = typeof wait === "number" ? wait : 40;
  const started = Date.now();
  const timer = setInterval(() => {
    void ctx.mcpReq
      .notify({
        method: "notifications/progress",
        params: {
          progressToken: token,
          progress: Math.round((Date.now() - started) / 1000),
          total,
          message: "Waiting for the human's feedback",
        },
      })
      .catch(() => {});
  }, PROGRESS_MS);
  return () => clearInterval(timer);
}

/** `Forward` over HTTP to the user's daemon, starting it if needed. */
export function httpForward(ensure: () => Promise<{ port: number; token: string }>): Forward {
  return async (tool, args, projectRoot) => {
    const lock = await ensure();
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${lock.port}/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${lock.token}`, "content-type": "application/json" },
        body: JSON.stringify({ tool, args, projectRoot }),
        // await_feedback holds the request for up to 45 s.
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new KpError(
        "E_DAEMON",
        "The kostprobe daemon did not answer.",
        "Run `kostprobe doctor`, then retry the call.",
      );
    }
    const reply = RpcReply.safeParse(await res.json().catch(() => undefined));
    if (!reply.success)
      throw new KpError(
        "E_DAEMON",
        `Unexpected daemon reply (HTTP ${res.status}).`,
        "Run `kostprobe doctor`; a daemon of another version may be running.",
      );
    return reply.data;
  };
}
