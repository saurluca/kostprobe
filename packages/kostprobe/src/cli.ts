#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { KpError } from "./errors.ts";
import { run } from "./main.ts";

try {
  process.exitCode = await run(process.argv.slice(2), {
    env: process.env,
    // The entry script as invoked; `kostprobe daemon` is spawned through it.
    cliPath: process.argv[1] ?? "",
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    ...(process.stdin.isTTY ? { ask } : {}),
  });
} catch (e) {
  if (!(e instanceof KpError)) throw e;
  process.stderr.write(`${e.code}: ${e.message}\n${e.hint}\n`);
  process.exitCode = 1;
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}
