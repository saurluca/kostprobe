import type { z } from "zod";
import { KpError } from "../errors.ts";
import { SCHEMA_VERSION } from "../schema/common.ts";
import {
  Config,
  FeedbackEvent,
  LocalShare,
  Lockfile,
  Round,
  RulesFile,
  ShareFile,
  VersionLine,
} from "../schema/files.ts";
import { parse } from "../schema/parse.ts";

/** Every on-disk format, with its current schema. */
export const formats = {
  config: Config,
  version: VersionLine,
  round: Round,
  feedback: FeedbackEvent,
  rules: RulesFile,
  lockfile: Lockfile,
  share: ShareFile,
  localShare: LocalShare,
} as const satisfies Record<string, z.ZodType>;
export type Format = keyof typeof formats;

type Step = (data: Record<string, unknown>) => Record<string, unknown>;

/**
 * `steps[format][n]` upgrades schemaVersion n to n+1. Empty while every format is at v1.
 * A format change adds a step here and a sample in test/formats/v<n>/.
 */
export const steps: Record<Format, Record<number, Step>> = {
  config: {},
  version: {},
  round: {},
  feedback: {},
  rules: {},
  lockfile: {},
  share: {},
  localShare: {},
};

/** Upgrade raw data to the current schemaVersion, then validate it. */
export function load<F extends Format>(
  format: F,
  data: unknown,
  current = SCHEMA_VERSION,
): z.infer<(typeof formats)[F]> {
  if (typeof data !== "object" || data === null || Array.isArray(data))
    throw new KpError(
      "E_SCHEMA",
      `Invalid ${format}: not an object`,
      "Check the file is valid JSON.",
    );
  let obj = data as Record<string, unknown>;
  let v = obj.schemaVersion;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1)
    throw new KpError(
      "E_SCHEMA",
      `Invalid ${format}: schemaVersion missing`,
      "Fix the field `schemaVersion`.",
    );
  if (v > current)
    throw new KpError(
      "E_SCHEMA",
      `${format} has schemaVersion ${v}, this kostprobe supports ${current}`,
      "Upgrade kostprobe (npm i -D kostprobe@latest).",
    );
  while (v < current) {
    const step = steps[format][v];
    if (!step)
      throw new KpError(
        "E_SCHEMA",
        `No migration for ${format} v${v}`,
        "Report this as a bug; run kostprobe migrate after upgrading.",
      );
    obj = { ...step(obj), schemaVersion: v + 1 };
    v += 1;
  }
  // TS cannot narrow the indexed schema type; parse() validated against exactly that schema.
  return parse(formats[format], obj, format) as z.infer<(typeof formats)[F]>;
}
