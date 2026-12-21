import { z } from "zod";
import {
  $schema,
  direction,
  id,
  isoTime,
  itemId,
  pickTarget,
  roundId,
  ruleCategory,
  ruleId,
  ruleScope,
  schemaVersion,
  sha256,
  twinPath,
} from "./common.ts";

// spec §2.1
export const Config = z.strictObject({
  schemaVersion,
  $schema,
  css: z.strictObject({ css: z.string().min(1), config: z.string().min(1).optional() }),
  tailwind: z.enum(["auto", "v3", "v4"]),
  fonts: z
    .array(
      z.strictObject({
        family: z.string().min(1),
        src: z.string().min(1),
        weight: z.number().int().min(1).max(1000).optional(),
        style: z.enum(["normal", "italic"]).optional(),
      }),
    )
    .optional(),
  viewport: z.strictObject({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    deviceScaleFactor: z.number().positive().optional(),
  }),
  locale: z.string().min(2).optional(),
  bootstrap: z.enum(["grow", "code", "screenshots"]),
  share: z
    .strictObject({
      adapter: z.enum(["cloudflare", "vercel"]),
      defaultTtlHours: z.number().int().positive(),
    })
    .optional(),
});
export type Config = z.infer<typeof Config>;

// spec §2.3
export const VersionLine = z.strictObject({
  schemaVersion,
  v: z.number().int().positive(),
  at: isoTime,
  roundId: roundId.optional(),
  files: z.record(twinPath, sha256),
  note: z.string().optional(),
});
export type VersionLine = z.infer<typeof VersionLine>;

// spec §2.4
export const Question = z.union([
  z.strictObject({
    id,
    kind: z.enum(["single", "multi"]),
    prompt: z.string().min(1),
    options: z.array(z.strictObject({ id, label: z.string().min(1) })).min(2),
  }),
  z.strictObject({
    id,
    kind: z.literal("text"),
    prompt: z.string().min(1),
    placeholder: z.string().optional(),
  }),
]);

export const RoundItem = z.strictObject({
  id: itemId,
  label: z.string().min(1).max(40),
  bet: z.string().min(1).max(160),
  files: z.record(twinPath, z.strictObject({ baseHash: sha256.nullable() })),
  entry: id,
});

export const Round = z
  .strictObject({
    schemaVersion,
    $schema,
    id: roundId,
    createdAt: isoTime,
    status: z.enum(["open", "complete", "cancelled", "merged"]),
    title: z.string().min(1).max(80),
    brief: z.string().min(1).max(400),
    baseVersion: z.number().int().nonnegative(),
    items: z.array(RoundItem).min(1).max(3),
    recommended: itemId,
    questions: z.array(Question).max(2).optional(),
    sessionLabel: z.string().optional(),
    share: z.strictObject({ url: z.url(), expiresAt: isoTime }).optional(),
  })
  .superRefine(checkItems);
export type Round = z.infer<typeof Round>;

/** Item ids unique and `recommended` among them. Shared with `start_round` input. */
export function checkItems(
  r: { items: { id: string }[]; recommended: string },
  ctx: z.RefinementCtx,
): void {
  const ids = r.items.map((i) => i.id);
  if (new Set(ids).size !== ids.length)
    ctx.addIssue({ code: "custom", path: ["items"], message: "item ids must be unique" });
  if (!ids.includes(r.recommended))
    ctx.addIssue({ code: "custom", path: ["recommended"], message: "must be one of the item ids" });
}

// spec §2.5
export const Reviewer = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("owner") }),
  z.strictObject({
    kind: z.literal("guest"),
    name: z.string().min(1).max(40),
    via: z.literal("share"),
  }),
]);

/** Event bodies as the UI posts them (spec §4: without `at`, `reviewer`, `schemaVersion`). */
export const EventBody = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pick"), itemId: pickTarget }),
  z.strictObject({
    type: z.literal("reason"),
    itemId: pickTarget,
    chips: z.array(id).max(10),
    note: z.string().max(500).optional(),
  }),
  z.strictObject({
    type: z.literal("tweak"),
    itemId,
    path: twinPath,
    offset: z.number().int().nonnegative(),
    from: z.string(),
    to: z.string(),
    kind: z.enum(["class", "text"]),
  }),
  z.strictObject({
    type: z.literal("answer"),
    questionId: id,
    optionIds: z.array(id).optional(),
    text: z.string().max(2000).optional(),
  }),
  z.strictObject({ type: z.literal("submit"), direction }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({
    type: z.literal("vote"),
    voteId: z.string().min(1).max(64),
    itemId: pickTarget,
    comment: z.string().max(500).optional(),
  }),
]);
export type EventBody = z.infer<typeof EventBody>;

export const FeedbackEvent = z.intersection(
  z.object({ schemaVersion, at: isoTime, reviewer: Reviewer }),
  EventBody,
);
export type FeedbackEvent = z.infer<typeof FeedbackEvent>;

// spec §2.6
export const Evidence = z.strictObject({
  roundId,
  itemId: pickTarget.optional(),
  quote: z.string().max(500).optional(),
  at: isoTime,
  polarity: z.enum(["for", "against"]),
});

export const Rule = z.strictObject({
  id: ruleId,
  text: z.string().min(1).max(140),
  why: z.string().optional(),
  scope: ruleScope,
  category: ruleCategory,
  status: z.enum(["proposed", "accepted", "rejected", "retired"]),
  strength: z.number().min(0).max(1),
  evidence: z.array(Evidence),
  createdAt: isoTime,
  lastConfirmedAt: isoTime.optional(),
});
export type Rule = z.infer<typeof Rule>;

export const RulesFile = z.strictObject({ schemaVersion, $schema, rules: z.array(Rule) });
export type RulesFile = z.infer<typeof RulesFile>;

export const RuleView = Rule.extend({
  effectiveStrength: z.number().min(0).max(1),
  stale: z.boolean(),
  conflict: z.boolean(),
});
export type RuleView = z.infer<typeof RuleView>;

// spec §4
export const Lockfile = z.strictObject({
  schemaVersion,
  port: z.number().int().min(1).max(65535),
  protoPort: z.number().int().min(1).max(65535),
  pid: z.number().int().positive(),
  token: z.string().min(32),
  version: z.string().min(1),
  startedAt: isoTime,
});
export type Lockfile = z.infer<typeof Lockfile>;

// spec §7 — `~/.kostprobe/share.json`, written by `kostprobe connect cloudflare`
export const ShareFile = z.strictObject({
  schemaVersion,
  $schema,
  adapter: z.literal("cloudflare"),
  accountId: z.string().min(1),
  workerName: z.string().min(1),
  // https, or http on loopback for a local Worker (`wrangler dev`, Miniflare).
  workerUrl: z
    .url({ protocol: /^https?$/ })
    .refine(
      (u) => u.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(u),
      "https, or http on 127.0.0.1/localhost",
    ),
  d1DatabaseId: z.string().min(1),
  ownerSecret: z.string().min(32),
  // Present only when the OS keychain was unavailable (file fallback).
  apiToken: z.string().min(1).optional(),
  connectedAt: isoTime,
});
export type ShareFile = z.infer<typeof ShareFile>;

/** What the vote page shows (spec §7). Mirrors the Worker's `Page`. */
export const SharePage = z.strictObject({
  title: z.string().min(1).max(80),
  brief: z.string().min(1).max(400),
  viewport: z.strictObject({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  columns: z
    .array(
      z.strictObject({
        id: pickTarget,
        label: z.string().min(1).max(40),
        bet: z.string().min(1).max(160),
        entry: id,
        recommended: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(4),
});
export type SharePage = z.infer<typeof SharePage>;

/**
 * `~/.kostprobe/shares/<token>/meta.json`: one live share. Its rendered files sit next to it in
 * `files/`, so every upload can re-include all live shares (spec §7 "Uploads").
 */
export const LocalShare = z.strictObject({
  schemaVersion,
  token: z.string().regex(/^[0-9a-f]{32}$/, "128-bit hex token"),
  roundId,
  projectRoot: z.string().min(1),
  expiresAt: isoTime,
  page: SharePage,
});
export type LocalShare = z.infer<typeof LocalShare>;
