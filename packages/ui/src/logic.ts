import type { EventBody, Round } from "./api.ts";

type Direction = Extract<EventBody, { type: "submit" }>["direction"];

export type { Direction };

/** Stable chip ids (spec §2.5); labels are localised by `config.locale`. */
export const CHIPS = ["too-busy", "too-plain", "off-brand", "unclear", "copy", "love-it"] as const;
type Labels = Record<(typeof CHIPS)[number], string>;
const EN: Labels = {
  "too-busy": "Too busy",
  "too-plain": "Too plain",
  "off-brand": "Off-brand",
  unclear: "Unclear",
  copy: "Copy",
  "love-it": "Love it",
};
const LABELS: Record<string, Labels> = {
  de: {
    "too-busy": "Zu unruhig",
    "too-plain": "Zu schlicht",
    "off-brand": "Passt nicht zur Marke",
    unclear: "Unklar",
    copy: "Text",
    "love-it": "Gefällt mir",
  },
};
export const chipLabels = (locale = "en"): Labels => LABELS[locale.split("-")[0] ?? ""] ?? EN;

/** FNV-1a seed plus mulberry32: the same round always shows the same order. */
function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(xs: readonly T[], seed: string): T[] {
  const out = [...xs];
  const next = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Column ids in display order: `current` first, then the items shuffled by round id. */
export const columnOrder = (round: Pick<Round, "id" | "items">): string[] => [
  "current",
  ...shuffle(
    round.items.map((i) => i.id),
    round.id,
  ),
];

/** Spec §6: on track when the agent's pick wins, otherwise refine. */
export const defaultDirection = (pick: string | undefined, recommended: string): Direction =>
  pick === recommended ? "on_track" : "refine";

export type Reason = { chips: string[]; note: string };

/** Events posted on Submit, in order: one reason per column that has any, the pick, the submit. */
export function submitEvents(
  pick: string,
  direction: Direction,
  reasons: Record<string, Reason>,
): EventBody[] {
  const out: EventBody[] = [];
  for (const [itemId, r] of Object.entries(reasons)) {
    const note = r.note.trim();
    if (!r.chips.length && !note) continue;
    out.push({ type: "reason", itemId, chips: r.chips, ...(note ? { note } : {}) });
  }
  out.push({ type: "pick", itemId: pick }, { type: "submit", direction });
  return out;
}

const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

type KeyAction = { kind: "focus"; column: number } | { kind: "note" } | { kind: "submit" };

/**
 * Spec §6 keys: 1–4 focus a column, R opens its note, Cmd/Ctrl+Enter submits. Enter picks
 * natively, because a column's focus target is its Pick button.
 */
export function keyAction(e: KeyboardEvent): KeyAction | undefined {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return { kind: "submit" };
  if (typing(e.target) || e.altKey || e.metaKey || e.ctrlKey) return undefined;
  if (/^[1-4]$/.test(e.key)) return { kind: "focus", column: Number(e.key) - 1 };
  if (e.key === "r" || e.key === "R") return { kind: "note" };
  return undefined;
}
