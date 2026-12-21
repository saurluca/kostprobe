import { z } from "zod";
import {
  direction,
  id,
  itemId,
  pickTarget,
  roundId,
  ruleCategory,
  ruleId,
  ruleScope,
  twinPath,
} from "./common.ts";
import { checkItems, Question, Round, RuleView } from "./files.ts";

// spec §3. Every tool accepts `projectRoot?`.
const projectRoot = z.string().min(1).optional();
const input = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ ...shape, projectRoot });

// A plain pattern, not z.base64(): its JSON Schema `format: "base64"` makes MCP clients (Claude
// Code's Ajv) warn on every start.
const base64 = z
  .string()
  .regex(/^(?:[0-9a-zA-Z+/]{4})*(?:[0-9a-zA-Z+/]{2}==|[0-9a-zA-Z+/]{3}=)?$/, "must be base64");

export const TwinFile = z.union([
  z.strictObject({ path: twinPath, html: z.string() }),
  z.strictObject({ path: twinPath, base64 }).refine((f) => f.path.startsWith("assets/"), {
    path: ["path"],
    message: "base64 files must be under assets/",
  }),
]);
export type TwinFile = z.infer<typeof TwinFile>;

export const CheckIssue = z.strictObject({
  severity: z.enum(["error", "warn"]),
  rule: z.string(),
  path: z.string().optional(),
  message: z.string(),
});
export type CheckIssue = z.infer<typeof CheckIssue>;

export const Summary = z.strictObject({
  picked: pickTarget.optional(),
  votes: z.record(z.string(), z.number().int().nonnegative()),
  reasons: z.array(
    z.strictObject({ itemId: pickTarget, chips: z.array(z.string()), note: z.string().optional() }),
  ),
  answers: z.record(z.string(), z.unknown()),
});
export type Summary = z.infer<typeof Summary>;

export const Result = Summary.extend({
  direction,
  winner: pickTarget,
  tweaks: z.array(
    z.strictObject({
      path: z.string(),
      from: z.string(),
      to: z.string(),
      kind: z.enum(["class", "text"]),
    }),
  ),
  guestVotes: z.array(
    z.strictObject({ name: z.string(), itemId: pickTarget, comment: z.string().optional() }),
  ),
});
export type Result = z.infer<typeof Result>;

export const ProposedRule = z
  .strictObject({
    ruleId: ruleId.optional(),
    polarity: z.enum(["for", "against"]).optional(),
    text: z.string().min(1).max(140).optional(),
    why: z.string().optional(),
    scope: ruleScope.optional(),
    category: ruleCategory.optional(),
    evidenceItemId: pickTarget.optional(),
    quote: z.string().max(500).optional(),
  })
  .superRefine((r, ctx) => {
    if (r.ruleId !== undefined) return;
    for (const k of ["text", "scope", "category"] as const)
      if (r[k] === undefined)
        ctx.addIssue({ code: "custom", path: [k], message: "required unless ruleId is set" });
  });

const target = z.union([z.strictObject({ path: twinPath }), z.strictObject({ roundId, itemId })]);
const viewport = z.strictObject({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  deviceScaleFactor: z.number().positive().optional(),
});
const roundStatus = z.enum(["open", "complete", "cancelled", "merged"]);

/** Input and output schema per tool. `contracts/tools.json` is generated from this. */
export const tools = {
  start_round: {
    input: input({
      title: z.string().min(1).max(80),
      brief: z.string().min(1).max(400),
      items: z
        .array(
          z.strictObject({
            id: itemId,
            label: z.string().min(1).max(40),
            bet: z.string().min(1).max(160),
            entry: id,
            files: z.array(TwinFile).min(1),
          }),
        )
        .min(1)
        .max(3),
      recommended: itemId,
      questions: z.array(Question).max(2).optional(),
    }).superRefine(checkItems),
    output: z.strictObject({ roundId, url: z.url(), warnings: z.array(CheckIssue) }),
  },
  await_feedback: {
    input: input({ roundId, maxWaitSeconds: z.number().int().min(1).max(45).optional() }),
    output: z.strictObject({
      status: z.enum(["pending", "complete", "cancelled", "merged"]),
      partial: Summary.optional(),
      result: Result.optional(),
    }),
  },
  cancel_round: {
    input: input({ roundId }),
    output: z.strictObject({ status: z.literal("cancelled") }),
  },
  get_round: {
    input: input({ roundId }),
    output: z.strictObject({ round: Round, summary: Summary }),
  },
  list_rounds: {
    input: input({
      status: roundStatus.optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    output: z.strictObject({
      rounds: z.array(
        z.strictObject({
          id: roundId,
          title: z.string(),
          status: roundStatus,
          createdAt: z.string(),
        }),
      ),
    }),
  },
  merge_round: {
    input: input({ roundId, itemId: pickTarget.optional() }),
    output: z.strictObject({ version: z.number().int().nonnegative() }),
  },
  twin_read: {
    input: input({
      paths: z.array(twinPath).optional(),
      version: z.number().int().positive().optional(),
    }),
    output: z.strictObject({
      version: z.number().int().nonnegative(),
      files: z.array(TwinFile),
      screens: z.array(
        z.strictObject({
          id,
          name: z.string().optional(),
          route: z.string().optional(),
          tags: z.array(z.string()).optional(),
        }),
      ),
      blocks: z.array(id),
    }),
  },
  twin_write: {
    input: input({
      files: z.array(TwinFile).min(1),
      note: z.string().max(200).optional(),
      replace: z.boolean().optional(),
    }),
    output: z.strictObject({
      version: z.number().int().nonnegative(),
      warnings: z.array(CheckIssue),
    }),
  },
  get_taste: {
    input: input({ screens: z.array(id).optional(), category: ruleCategory.optional() }),
    output: z.strictObject({ markdown: z.string(), rules: z.array(RuleView) }),
  },
  propose_rules: {
    input: input({ roundId, rules: z.array(ProposedRule).min(1).max(5) }),
    output: z.strictObject({ proposed: z.array(ruleId), updated: z.array(ruleId) }),
  },
  check: {
    input: input({ target }),
    output: z.strictObject({ issues: z.array(CheckIssue) }),
  },
  screenshot: {
    input: input({
      target: z.union([target, z.strictObject({ url: z.url() })]),
      viewport: viewport.optional(),
    }),
    output: z.strictObject({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
  },
  share_round: {
    input: input({ roundId, ttlHours: z.number().int().min(1).max(720).optional() }),
    output: z.strictObject({ url: z.url(), expiresAt: z.string() }),
  },
} as const;
