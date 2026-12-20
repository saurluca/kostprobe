import { useEffect, useState } from "preact/hooks";
import {
  listRules,
  type ProjectRules,
  patchRule,
  type RulePatch,
  type RuleView,
  watchEvents,
} from "./api.ts";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const CATEGORIES = ["visual", "copy", "motion", "flow", "other"] as const;
const cap = (s: string) => `${s[0]?.toUpperCase() ?? ""}${s.slice(1)}`;

/** Every known project's rules, reloaded on each daemon event (rules or rounds). */
function useRules(token: string) {
  const [projects, setProjects] = useState<ProjectRules[]>();
  const [error, setError] = useState<string>();
  const load = () =>
    listRules(token).then(
      (r) => {
        setProjects(r.projects);
        setError(undefined);
      },
      (e: unknown) => setError(message(e)),
    );
  useEffect(() => {
    const ctl = new AbortController();
    void load();
    void watchEvents(token, () => void load(), ctl.signal);
    return () => ctl.abort();
  }, [token]);
  return { projects, error, load };
}

/** Status in words, never colour alone (spec §6). */
function statusText(r: RuleView): string {
  if (r.conflict) return "Conflict: newer evidence goes against it";
  if (r.stale) return "Stale: not confirmed for a long time";
  if (r.status === "accepted") return `Accepted · strength ${r.effectiveStrength.toFixed(1)}`;
  return cap(r.status);
}

const scopeText = (s: RuleView["scope"]): string =>
  s === "global"
    ? "everywhere"
    : (["screens", "blocks", "tags"] as const)
        .flatMap((k) => (s[k]?.length ? [`${k} ${s[k].join(", ")}`] : []))
        .join(" · ");

const BTN = "rounded-md px-3 py-1.5 text-sm font-medium";
const PRIMARY = `${BTN} bg-blue-900 text-white hover:bg-blue-950 disabled:bg-stone-400 disabled:text-stone-900`;
const SECONDARY = `${BTN} border border-stone-400 text-stone-900 hover:bg-stone-100`;

/** One rule with Accept / Edit / Reject (proposed) or Edit / Retire (accepted). */
export function RuleCard(props: {
  token: string;
  projectId: string;
  rule: RuleView;
  onChange: () => unknown;
}) {
  const { token, projectId, rule } = props;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(rule.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const proposed = rule.status === "proposed";
  const send = async (patch: RulePatch) => {
    setBusy(true);
    setError(undefined);
    try {
      await patchRule(token, projectId, rule.id, patch);
      setEditing(false);
      await props.onChange();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const quote = rule.evidence.findLast((e) => e.quote)?.quote;
  return (
    <li class="rounded-lg border border-stone-300 bg-white p-4" aria-labelledby={`rule-${rule.id}`}>
      {editing ? (
        <form
          class="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(proposed ? { text, status: "accepted" } : { text });
          }}
        >
          <label class="flex flex-col gap-1 text-sm">
            Rule text
            <input
              id={`rule-${rule.id}`}
              value={text}
              maxLength={140}
              required
              onInput={(e) => setText(e.currentTarget.value)}
              class="rounded-md border border-stone-400 p-2 text-base"
            />
          </label>
          <div class="flex gap-2">
            <button type="submit" disabled={busy || !text.trim()} class={PRIMARY}>
              {proposed ? "Save and accept" : "Save"}
            </button>
            <button type="button" onClick={() => setEditing(false)} class={SECONDARY}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <p id={`rule-${rule.id}`} class="font-medium text-blue-950">
          {rule.text}
        </p>
      )}
      <p class="mt-1 text-sm text-stone-700">
        <span class="font-medium text-stone-900">{statusText(rule)}</span> · {cap(rule.category)} ·{" "}
        {scopeText(rule.scope)} · {rule.id}
      </p>
      {(rule.why || quote) && (
        <p class="mt-1 text-sm text-stone-700">{rule.why ?? `You said: “${quote}”`}</p>
      )}
      {!editing && (proposed || rule.status === "accepted") && (
        <div class="mt-3 flex gap-2">
          {proposed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void send({ status: "accepted" })}
              class={PRIMARY}
            >
              Accept
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => setEditing(true)} class={SECONDARY}>
            Edit
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void send({ status: proposed ? "rejected" : "retired" })}
            class={SECONDARY}
          >
            {proposed ? "Reject" : "Retire"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" class="mt-2 text-sm text-red-800">
          {error}
        </p>
      )}
    </li>
  );
}

function Rules(props: {
  token: string;
  projectId: string;
  rules: RuleView[];
  title: string;
  onChange: () => unknown;
}) {
  if (props.rules.length === 0) return null;
  return (
    <section class="mt-6">
      <h3 class="mb-2 font-semibold text-stone-900">
        {props.title} ({props.rules.length})
      </h3>
      <ul class="space-y-3">
        {props.rules.map((r) => (
          <RuleCard
            key={`${r.id}:${r.text}:${r.status}`}
            token={props.token}
            projectId={props.projectId}
            rule={r}
            onChange={props.onChange}
          />
        ))}
      </ul>
    </section>
  );
}

/** `/taste` (spec §6): proposed first, then conflicts, accepted by category, stale collapsed. */
export function TastePage({ token }: { token: string }) {
  const { projects, error, load } = useRules(token);
  document.title = "Taste · Kostprobe";
  return (
    <main class="mx-auto max-w-3xl px-4 py-8">
      <h1 class="text-2xl font-semibold">Taste</h1>
      {error && (
        <p role="alert" class="mt-4 text-red-800">
          {error}
        </p>
      )}
      {projects?.length === 0 && (
        <p class="mt-4 text-stone-700">
          No projects yet. Rules show up here once your agent has run a round.
        </p>
      )}
      {projects?.map((p) => {
        const by = (f: (r: RuleView) => boolean) => p.rules.filter(f);
        const live = (r: RuleView) => r.status === "accepted" && !r.conflict && !r.stale;
        const common = { token, projectId: p.projectId, onChange: load };
        return (
          <section key={p.projectId} class="mt-8" aria-labelledby={`project-${p.projectId}`}>
            <h2 id={`project-${p.projectId}`} class="text-xl font-semibold text-blue-950">
              {p.project}
            </h2>
            {!p.rules.some((r) => r.status === "accepted" || r.status === "proposed") && (
              <p class="mt-2 text-stone-700">
                No rules yet. Your agent proposes them after a round.
              </p>
            )}
            <Rules {...common} title="Proposed" rules={by((r) => r.status === "proposed")} />
            <Rules {...common} title="Conflicts" rules={by((r) => r.conflict)} />
            {CATEGORIES.map((c) => (
              <Rules
                key={c}
                {...common}
                title={cap(c)}
                rules={by((r) => live(r) && r.category === c)}
              />
            ))}
            {by((r) => r.stale).length > 0 && (
              <details class="mt-6">
                <summary class="cursor-pointer font-semibold text-stone-900">
                  Stale rules ({by((r) => r.stale).length})
                </summary>
                <Rules {...common} title="Stale" rules={by((r) => r.stale)} />
              </details>
            )}
          </section>
        );
      })}
    </main>
  );
}

/** After submit: the rules the agent proposed from (or confirmed with) this round. */
export function RoundRules(props: { token: string; projectId: string; roundId: string }) {
  const { projects, error, load } = useRules(props.token);
  const rules =
    projects
      ?.find((p) => p.projectId === props.projectId)
      ?.rules.filter((r) => r.evidence.some((e) => e.roundId === props.roundId)) ?? [];
  return (
    <section class="mx-auto max-w-3xl px-4 py-6" aria-labelledby="round-rules">
      <h2 id="round-rules" class="text-xl font-semibold text-blue-950">
        Rules from this round
      </h2>
      {error && (
        <p role="alert" class="mt-2 text-red-800">
          {error}
        </p>
      )}
      <p role="status" class="mt-1 text-stone-700">
        {rules.length === 0
          ? "Waiting for your agent to propose rules from your feedback…"
          : "Accept the ones that match your taste. Your agent follows accepted rules."}
      </p>
      <ul class="mt-3 space-y-3">
        {rules.map((r) => (
          <RuleCard
            key={`${r.id}:${r.text}:${r.status}`}
            token={props.token}
            projectId={props.projectId}
            rule={r}
            onChange={load}
          />
        ))}
      </ul>
    </section>
  );
}
