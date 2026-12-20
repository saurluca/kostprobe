#!/usr/bin/env node
import { KpError } from "./errors.ts";
import { run } from "./main.ts";

try {
  process.exitCode = await run(process.argv.slice(2), {
    env: process.env,
    // The entry script as invoked; `kostprobe daemon` is spawned through it.
    cliPath: process.argv[1] ?? "",
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  });
} catch (e) {
  if (!(e instanceof KpError)) throw e;
  process.stderr.write(`${e.code}: ${e.message}\n${e.hint}\n`);
  process.exitCode = 1;
}
