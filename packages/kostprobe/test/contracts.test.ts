import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { createShim, INSTRUCTIONS, LISTED } from "../src/shim/mcp.ts";

async function connect() {
  const server = createShim({
    version: "1.0.0",
    cwd: "/",
    forward: async () => ({
      ok: false,
      error: { code: "E_DAEMON", message: "down", hint: "Run `kostprobe doctor`." },
    }),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

describe("MCP shim", () => {
  // contracts/tools.json is generated and committed. Update with `bun run contracts:update`.
  it("tools/list matches contracts/tools.json", async () => {
    const client = await connect();
    const { tools: listed } = await client.listTools();
    expect(listed.map((t) => t.name)).toEqual(LISTED);
    const contract = listed.map(({ name, inputSchema, outputSchema }) => ({
      name,
      inputSchema,
      outputSchema,
    }));
    // MCP clients validate with Ajv, which warns on formats it doesn't know.
    expect(JSON.stringify(contract)).not.toMatch(/"format":"(?!uri|date-time|email|uuid)/);
    await expect(`${JSON.stringify(contract, null, 2)}\n`).toMatchFileSnapshot(
      "../../../contracts/tools.json",
    );
    await client.close();
  });

  it("keeps the instructions short, key rules first", async () => {
    const client = await connect();
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(INSTRUCTIONS.length).toBeLessThanOrEqual(4096);
    expect(INSTRUCTIONS.slice(0, 512)).toMatch(/start_round[\s\S]*await_feedback/);
    await client.close();
  });

  it("turns a daemon error into isError with code, message and hint", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "list_rounds", arguments: {} });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toEqual({
      code: "E_DAEMON",
      message: "down",
      hint: "Run `kostprobe doctor`.",
    });
    await client.close();
  });
});
