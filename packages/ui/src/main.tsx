import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { type InboxRound, listRounds, takeToken, watchEvents } from "./api.ts";
import { Notice, RoundView } from "./round.tsx";
import "./style.css";

function Header() {
  return (
    <header class="bg-blue-950 text-white">
      <nav class="mx-auto flex max-w-7xl items-center gap-6 px-4 py-3" aria-label="Main">
        <a href="/" class="font-semibold tracking-tight">
          Kostprobe
        </a>
        <a href="/" class="text-blue-100 hover:text-white">
          Inbox
        </a>
        <a href="/taste" class="text-blue-100 hover:text-white">
          Taste
        </a>
      </nav>
    </header>
  );
}

const NO_TOKEN = "Open this page from the link your agent printed. It carries the access token.";

function Inbox({ token }: { token: string }) {
  const [rounds, setRounds] = useState<InboxRound[]>();
  const [error, setError] = useState<string>();
  const [perm, setPerm] = useState(
    typeof Notification === "undefined" ? "denied" : Notification.permission,
  );
  const seen = useRef<Set<string>>(undefined);

  useEffect(() => {
    const ctl = new AbortController();
    const load = () =>
      listRounds(token).then(
        ({ rounds }) => {
          const before = seen.current;
          seen.current = new Set(rounds.map((r) => r.id));
          if (
            before &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          )
            for (const r of rounds)
              if (!before.has(r.id))
                new Notification(`New round: ${r.title}`, { body: r.projectName });
          setRounds(rounds);
          setError(undefined);
        },
        (e: unknown) => setError(String(e instanceof Error ? e.message : e)),
      );
    void load();
    void watchEvents(token, () => void load(), ctl.signal);
    return () => ctl.abort();
  }, [token]);

  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <div class="mb-6 flex items-center justify-between gap-4">
        <h1 class="text-2xl font-semibold">Open rounds</h1>
        {perm === "default" && (
          <button
            type="button"
            class="rounded-md border border-stone-400 px-3 py-1.5 text-sm hover:bg-stone-200"
            onClick={() => void Notification.requestPermission().then(setPerm)}
          >
            Notify me about new rounds
          </button>
        )}
      </div>
      {error && <Notice>{error}</Notice>}
      {rounds?.length === 0 && (
        <p class="text-stone-700">No open rounds. Your agent will start one.</p>
      )}
      <ul class="space-y-3">
        {rounds?.map((r) => (
          <li key={`${r.projectId}/${r.id}`}>
            <a
              href={`/r/${r.projectId}/${r.id}`}
              class="block rounded-lg border border-stone-300 bg-white p-4 hover:border-blue-900"
            >
              <span class="block font-medium text-blue-950">{r.title}</span>
              <span class="mt-1 block text-sm text-stone-700">
                {r.projectName}
                {r.sessionLabel && ` · ${r.sessionLabel}`} ·{" "}
                <time dateTime={r.createdAt}>{new Date(r.createdAt).toLocaleString()}</time>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}

function App() {
  const token = takeToken();
  const path = location.pathname;
  const m = /^\/r\/([^/]+)\/([^/]+)\/?$/.exec(path);
  let page: preact.ComponentChildren;
  if (!token) page = <Notice>{NO_TOKEN}</Notice>;
  else if (m?.[1] && m[2]) page = <RoundView token={token} projectId={m[1]} roundId={m[2]} />;
  else if (path === "/taste") page = <Notice>The taste ledger arrives in a later version.</Notice>;
  else page = <Inbox token={token} />;
  return (
    <>
      <Header />
      {page}
    </>
  );
}

const root = document.getElementById("app");
if (root) render(<App />, root);
