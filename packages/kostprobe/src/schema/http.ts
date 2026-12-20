import { z } from "zod";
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
