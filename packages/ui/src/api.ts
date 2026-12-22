// The UI ↔ daemon contract (spec §4). Every response shape the UI relies on lives in this file.
import type { Config, EventBody, Round, RuleView } from "../../kostprobe/src/schema/files.ts";
import type { RulePatch } from "../../kostprobe/src/schema/http.ts";
import type { Result, Summary } from "../../kostprobe/src/schema/tools.ts";

export type { EventBody, Round, RulePatch, RuleView };

/** One row of `GET /api/rounds?status=` (rounds of all projects, newest first). */
export type InboxRound = Pick<Round, "id" | "title" | "status" | "createdAt" | "sessionLabel"> & {
  projectId: string;
  /** The project root's directory name. */
  project: string;
};
export type RoundList = { rounds: InboxRound[] };

/** `GET /api/rounds/<projectId>/<roundId>`: the RoundView. */
export type RoundDetail = {
  round: Round;
  summary: Summary;
  /** Votes from the share link (spec §7), oldest first. */
  guestVotes: Result["guestVotes"];
  project: string;
  viewport: Config["viewport"];
  locale?: string;
  /** Prototype URLs on the prototype port: `current` and each item id. */
  prototypes: Record<string, string>;
};

const TOKEN_KEY = "kostprobe.token";

/** Move `#t=<token>` from the URL into sessionStorage, so it isn't in history or screenshots. */
export function takeToken(
  loc: Location = location,
  store: Storage = sessionStorage,
): string | null {
  const t = new URLSearchParams(loc.hash.slice(1)).get("t");
  if (t) {
    store.setItem(TOKEN_KEY, t);
    history.replaceState(null, "", loc.pathname + loc.search);
  }
  return store.getItem(TOKEN_KEY);
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const headers = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

async function call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...headers(token), ...init.headers } });
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; hint?: string };
  };
  if (!res.ok) {
    const e = body.error;
    throw new HttpError(
      res.status,
      e ? `${e.message ?? ""} ${e.hint ?? ""}`.trim() : res.statusText,
    );
  }
  return body as T;
}

export const listRounds = (token: string): Promise<RoundList> =>
  call(token, "/api/rounds?status=open");

export const getRound = (token: string, projectId: string, roundId: string): Promise<RoundDetail> =>
  call(token, `/api/rounds/${projectId}/${roundId}`);

export const postEvent = (
  token: string,
  projectId: string,
  roundId: string,
  body: EventBody,
): Promise<unknown> =>
  call(token, `/api/rounds/${projectId}/${roundId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** `GET /api/rules`: every known project's rules, with decay, stale and conflict derived. */
export type ProjectRules = { projectId: string; project: string; rules: RuleView[] };

export const listRules = (token: string): Promise<{ projects: ProjectRules[] }> =>
  call(token, "/api/rules");

export const patchRule = (
  token: string,
  projectId: string,
  id: string,
  patch: RulePatch,
): Promise<{ rule: RuleView }> =>
  call(token, `/api/projects/${projectId}/rules/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });

/** Split an SSE buffer into complete events; comments (keepalives) are dropped. */
export function parseSse(buf: string): { events: { event: string; data: string }[]; rest: string } {
  const blocks = buf.replaceAll("\r\n", "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  const events = [];
  for (const block of blocks) {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length) events.push({ event, data: data.join("\n") });
  }
  return { events, rest };
}

const POLL_MS = 2000;

/**
 * Read `/events` with `fetch()` streaming (EventSource can't send the bearer header) and call
 * `onEvent` per event. Reconnects with backoff (1 s doubling to 30 s) until `signal` aborts.
 * Through a tunnel (not 127.0.0.1) it polls instead: quick tunnels don't stream responses.
 */
export async function watchEvents(
  token: string,
  onEvent: (event: string, data: string) => void,
  signal: AbortSignal,
  local = location.hostname === "127.0.0.1",
): Promise<void> {
  if (!local) {
    const timer = setInterval(() => onEvent("poll", ""), POLL_MS);
    signal.addEventListener("abort", () => clearInterval(timer), { once: true });
    return;
  }
  let delay = 1000;
  while (!signal.aborted) {
    try {
      const res = await fetch("/events", { headers: headers(token), signal });
      if (!res.ok || !res.body) throw new HttpError(res.status, res.statusText);
      delay = 1000;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const parsed = parseSse(buf + value);
        buf = parsed.rest;
        for (const e of parsed.events) onEvent(e.event, e.data);
      }
    } catch (e) {
      // An abort ends the loop via its condition.
      if (e instanceof HttpError && e.status === 401) return; // A new token won't appear by retrying.
    }
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 30_000);
  }
}
