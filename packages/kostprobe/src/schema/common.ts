import { z } from "zod";

/** Every on-disk file and JSONL line carries this (spec conventions). */
export const SCHEMA_VERSION = 1;
export const schemaVersion = z.literal(SCHEMA_VERSION);
/** Lets editors point at the published JSON Schema. */
export const $schema = z.string().optional();

export const isoTime = z.iso.datetime();
export const roundId = z.string().regex(/^r-\d{8}-[a-z2-7]{6}$/, "round id like r-20261220-k3f7qa");
export const itemId = z.string().regex(/^[abc]$/, "item id a, b or c");
export const ruleId = z.string().regex(/^t[1-9]\d*$/, "rule id like t1");
export const pickTarget = z.union([itemId, z.literal("current")]);
export const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "sha256 hex");
export const id = z.string().regex(/^[a-z0-9-]+$/, "lowercase [a-z0-9-]");

/**
 * Shape check for twin paths. Containment (realpath, symlinks) is enforced by the file layer;
 * this only rejects what is wrong on its face.
 */
export const twinPath = z
  .string()
  .min(1)
  .refine((p) => !p.includes("\0"), "must not contain NUL")
  .refine((p) => !p.startsWith("/") && !/^[a-zA-Z]:/.test(p) && !p.includes("\\"), "POSIX relative")
  .refine((p) => !p.split("/").includes(".."), "must not contain ..")
  .refine(
    (p) => /^(screens|blocks|assets)\/./.test(p),
    "must start with screens/, blocks/ or assets/",
  );

export const direction = z.enum(["on_track", "refine", "rethink"]);
export const ruleCategory = z.enum(["visual", "copy", "motion", "flow", "other"]);
export const ruleScope = z.union([
  z.literal("global"),
  z.strictObject({
    screens: z.array(id).optional(),
    blocks: z.array(id).optional(),
    tags: z.array(id).optional(),
  }),
]);
