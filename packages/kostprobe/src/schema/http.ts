import { z } from "zod";
import { ERROR_CODES } from "../errors.ts";
import { tools } from "./tools.ts";

// spec §4 (internal shim ↔ daemon and UI ↔ daemon API)
export const RpcRequest = z.strictObject({
  tool: z.enum(Object.keys(tools) as [keyof typeof tools, ...(keyof typeof tools)[]]),
  args: z.unknown(),
  projectRoot: z.string().min(1).optional(),
});
export type RpcRequest = z.infer<typeof RpcRequest>;

export const RulePatch = z
  .strictObject({
    status: z.enum(["accepted", "rejected", "retired"]).optional(),
    text: z.string().min(1).max(140).optional(),
  })
  .refine((p) => p.status !== undefined || p.text !== undefined, "status or text is required");
export type RulePatch = z.infer<typeof RulePatch>;

export const Health = z.strictObject({
  ok: z.literal(true),
  version: z.string().min(1),
  pid: z.number().int().positive(),
});
export type Health = z.infer<typeof Health>;

/** `POST /shutdown`: `deferred` means the daemon exits later, once idle (spec §4). */
export const ShutdownReply = z.strictObject({ ok: z.literal(true), deferred: z.boolean() });

export const ErrorBody = z.strictObject({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  hint: z.string(),
});

export const RpcReply = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: ErrorBody }),
]);
export type RpcReply = z.infer<typeof RpcReply>;
