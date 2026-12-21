import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { type EventBody, getRound, postEvent, type RoundDetail, watchEvents } from "./api.ts";
import {
  CHIPS,
  chipLabels,
  columnOrder,
  type Direction,
  defaultDirection,
  keyAction,
  type Reason,
  submitEvents,
} from "./logic.ts";
import { RoundRules } from "./taste.tsx";

export const Notice = ({ children }: { children: ComponentChildren }) => (
  <p role="alert" class="mx-auto my-8 max-w-xl rounded-lg border border-stone-300 bg-white p-4">
    {children}
  </p>
);

const DIRECTIONS: { id: Direction; label: string }[] = [
  { id: "on_track", label: "On track" },
  { id: "refine", label: "Refine" },
  { id: "rethink", label: "Rethink" },
];
const EMPTY: Reason = { chips: [], note: "" };
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Fit all phone frames side by side by width, never larger than 1:1 and never below 70 %, so text
 * stays readable; the page scrolls instead (down, or sideways when the window is narrow). Per
 * column: 12 px frame border, 24 px padding, 24 px gap; 32 px page padding.
 */
function useScale(cols: number, w: number): number {
  const fit = () => Math.max(0.7, Math.min(1, (innerWidth - 32 - cols * 60) / (cols * w)));
  const [s, setS] = useState(fit);
  useEffect(() => {
    const on = () => setS(fit());
    on();
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, [cols, w]);
  return s;
}

export function RoundView(props: { token: string; projectId: string; roundId: string }) {
  const { token, projectId, roundId } = props;
  const [detail, setDetail] = useState<RoundDetail>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<"submitted" | "cancelled">();
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<string>();
  const [direction, setDirection] = useState<Direction>();
  const [reasons, setReasons] = useState<Record<string, Reason>>({});
  const active = useRef(0);
  const pickEls = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const ctl = new AbortController();
    const load = () =>
      getRound(token, projectId, roundId).then(setDetail, (e: unknown) => setError(message(e)));
    void load();
    void watchEvents(token, () => void load(), ctl.signal);
    return () => ctl.abort();
  }, [token, projectId, roundId]);

  const round = detail?.round;
  const cols = round ? columnOrder(round) : [];
  const open = round?.status === "open" && !done;
  const dir = direction ?? defaultDirection(pick, round?.recommended ?? "");
  const scale = useScale(cols.length || 1, detail?.viewport.width ?? 390);

  async function send(events: EventBody[], outcome: typeof done) {
    setBusy(true);
    setError(undefined);
    try {
      for (const e of events) await postEvent(token, projectId, roundId, e);
      setDone(outcome);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const submit = () => {
    if (pick && !busy) void send(submitEvents(pick, dir, reasons), "submitted");
  };
  const cancel = () => {
    if (!busy && confirm("Close this round without a decision?"))
      void send([{ type: "cancel" }], "cancelled");
  };

  // Latest handlers for the document-level key listener.
  const keys = useRef<(e: KeyboardEvent) => void>(undefined);
  keys.current = (e) => {
    if (!open) return;
    const a = keyAction(e);
    if (!a) return;
    e.preventDefault();
    const col = cols[active.current];
    // Focus lands on the column's Pick button, so Enter picks it natively.
    if (a.kind === "focus") pickEls.current[a.column]?.focus();
    // Notes are always rendered, so focus is immediate and no typed key is lost.
    else if (a.kind === "note") document.getElementById(`note-${col}`)?.focus();
    else submit();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current?.(e);
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, []);

  if (!round) return <Notice>{error ?? "Loading round…"}</Notice>;
  document.title = `${round.title} · Kostprobe`;
  const labels = chipLabels(detail.locale);
  const labelOf = (c: string) => round.items.find((i) => i.id === c)?.label ?? "Current";
  const setReason = (c: string, r: Partial<Reason>) =>
    setReasons((rs) => ({ ...rs, [c]: { ...EMPTY, ...rs[c], ...r } }));

  return (
    <main class="pb-40">
      <section class="border-b border-stone-300 bg-white">
        <div class="mx-auto max-w-7xl px-4 py-5">
          <p class="text-sm text-stone-700">
            {detail.project}
            {round.sessionLabel && ` · ${round.sessionLabel}`}
          </p>
          <h1 class="mt-1 text-2xl font-semibold text-blue-950">{round.title}</h1>
          <p class="mt-2 max-w-3xl text-stone-800">{round.brief}</p>
          {round.share && (
            <p class="mt-2 text-sm text-stone-700">
              Shared:{" "}
              <a
                class="text-blue-900 underline"
                href={round.share.url}
                target="_blank"
                rel="noreferrer"
              >
                {round.share.url}
              </a>{" "}
              until {new Date(round.share.expiresAt).toLocaleString()}
            </p>
          )}
          {!open && (
            <p role="status" class="mt-3 font-medium">
              {done === "submitted"
                ? "Sent to your agent. You can close this tab."
                : done === "cancelled"
                  ? "Round cancelled. You can close this tab."
                  : `This round is ${round.status}.`}
            </p>
          )}
        </div>
      </section>

      {(done === "submitted" || round.status === "complete" || round.status === "merged") && (
        <RoundRules token={token} projectId={projectId} roundId={roundId} />
      )}

      <div class="mx-auto flex max-w-max gap-6 overflow-x-auto px-4 py-6">
        {cols.map((c, i) => {
          const item = round.items.find((x) => x.id === c);
          const r = reasons[c] ?? EMPTY;
          const picked = pick === c;
          const guests = detail.guestVotes.filter((v) => v.itemId === c);
          const w = detail.viewport.width;
          const h = detail.viewport.height;
          return (
            <section
              key={c}
              aria-labelledby={`col-${c}`}
              aria-describedby={`bet-${c}`}
              onFocusIn={() => {
                active.current = i;
              }}
              class={`flex flex-col gap-3 rounded-xl border-2 p-3 ${picked ? "border-blue-900 bg-blue-50" : "border-transparent"}`}
              style={{ width: `${w * scale + 36}px` }}
            >
              <div class="flex flex-wrap items-center gap-2">
                <h2 id={`col-${c}`} class="font-semibold">
                  <span class="mr-1 inline-block rounded bg-stone-200 px-1.5 text-sm" aria-hidden>
                    {i + 1}
                  </span>
                  {labelOf(c)}
                </h2>
                {c === round.recommended && (
                  <span class="rounded-full bg-blue-900 px-2 py-0.5 text-xs font-medium text-white">
                    Agent's pick
                  </span>
                )}
                {picked && (
                  <span class="rounded-full border border-blue-900 px-2 py-0.5 text-xs font-medium text-blue-950">
                    ✓ Your pick
                  </span>
                )}
              </div>
              <p id={`bet-${c}`} class="text-sm text-stone-700">
                {item?.bet ?? "What you have now."}
              </p>
              <div
                class="overflow-hidden rounded-[2rem] border-[6px] border-stone-900 bg-white shadow-lg"
                style={{ width: `${w * scale + 12}px`, height: `${h * scale + 12}px` }}
              >
                <iframe
                  title={`Prototype: ${labelOf(c)}`}
                  src={detail.prototypes[c]}
                  sandbox="allow-scripts"
                  referrerpolicy="no-referrer"
                  style={{
                    width: `${w}px`, // Preact 11 adds no px to numbers.
                    height: `${h}px`,
                    transform: `scale(${scale})`,
                    transformOrigin: "0 0",
                  }}
                />
              </div>
              {guests.length > 0 && (
                <div class="text-sm">
                  <h3 class="font-medium">
                    {guests.length} guest {guests.length === 1 ? "vote" : "votes"}
                  </h3>
                  <ul aria-label={`Guest votes for ${labelOf(c)}`} class="mt-1 flex flex-col gap-1">
                    {guests.map((v, j) => (
                      // Guests may share a name and vote twice; votes are append-only, so the position is stable.
                      <li key={j}>
                        <strong>{v.name}</strong>
                        {v.comment && <span class="text-stone-700">: {v.comment}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {open && (
                <>
                  <button
                    ref={(el) => {
                      pickEls.current[i] = el;
                    }}
                    type="button"
                    aria-pressed={picked}
                    onClick={() => setPick(c)}
                    class={`rounded-md px-3 py-2 font-medium ${picked ? "bg-blue-900 text-white" : "border border-blue-900 text-blue-950 hover:bg-blue-50"}`}
                  >
                    {picked ? "✓ Picked" : `Pick ${labelOf(c)}`}
                  </button>
                  <fieldset class="flex flex-wrap gap-1.5">
                    <legend class="sr-only">Reasons for {labelOf(c)}</legend>
                    {CHIPS.map((chip) => {
                      const on = r.chips.includes(chip);
                      return (
                        <button
                          key={chip}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setReason(c, {
                              chips: on ? r.chips.filter((x) => x !== chip) : [...r.chips, chip],
                            })
                          }
                          class={`rounded-full border px-2.5 py-1 text-sm ${on ? "border-blue-900 bg-blue-900 text-white" : "border-stone-400 bg-white text-stone-800 hover:border-blue-900"}`}
                        >
                          {on && "✓ "}
                          {labels[chip]}
                        </button>
                      );
                    })}
                  </fieldset>
                  <label class="flex flex-col gap-1 text-sm">
                    Note (optional)
                    <textarea
                      id={`note-${c}`}
                      maxLength={500}
                      rows={2}
                      value={r.note}
                      onInput={(e) => setReason(c, { note: e.currentTarget.value })}
                      class="rounded-md border border-stone-400 bg-white p-2 text-base"
                    />
                  </label>
                </>
              )}
            </section>
          );
        })}
      </div>

      {open && (
        <div class="fixed inset-x-0 bottom-0 border-t border-stone-300 bg-white">
          <div class="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
            <p class="min-w-40">
              Pick: <strong>{pick ? labelOf(pick) : "none yet"}</strong>
            </p>
            <fieldset class="flex flex-wrap items-center gap-3">
              <legend class="sr-only">Direction</legend>
              <span aria-hidden class="text-stone-700">
                Direction
              </span>
              {DIRECTIONS.map((d) => (
                <label key={d.id} class="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="direction"
                    value={d.id}
                    checked={dir === d.id}
                    onChange={() => setDirection(d.id)}
                    class="size-4 accent-blue-900"
                  />
                  {d.label}
                </label>
              ))}
            </fieldset>
            <div class="ml-auto flex gap-3">
              <button
                type="button"
                onClick={cancel}
                disabled={busy}
                class="rounded-md border border-stone-400 px-4 py-2 hover:bg-stone-100"
              >
                Cancel round
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={!pick || busy}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                class="rounded-md bg-blue-900 px-4 py-2 font-medium text-white hover:bg-blue-950 disabled:bg-stone-400 disabled:text-stone-900"
              >
                Submit
              </button>
            </div>
            {error && (
              <p role="alert" class="w-full text-red-800">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
