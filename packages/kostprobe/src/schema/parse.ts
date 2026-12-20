import type { z } from "zod";
import { KpError } from "../errors.ts";

/** Parse or throw `E_SCHEMA` whose hint names the first failing field (spec §5). */
export function parse<T extends z.ZodType>(schema: T, data: unknown, what: string): z.infer<T> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue?.path.length ? issue.path.join(".") : "(root)";
  throw new KpError(
    "E_SCHEMA",
    `Invalid ${what}: ${field}: ${issue?.message ?? "invalid"}`,
    `Fix the field \`${field}\` in ${what}.`,
  );
}
