import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formats } from "../src/migrations/index.ts";

// schemas/ is generated and committed. Update with `bun run contracts:update`.
describe("published JSON Schemas", () => {
  it.each(Object.entries(formats))("%s", async (name, schema) => {
    const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });
    await expect(`${JSON.stringify(json, null, 2)}\n`).toMatchFileSnapshot(
      `../schemas/${name}.schema.json`,
    );
  });
});
