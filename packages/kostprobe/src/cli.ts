#!/usr/bin/env node
import { run } from "./main.ts";

const { code, out } = run(process.argv.slice(2));
(code === 0 ? process.stdout : process.stderr).write(out);
process.exitCode = code;
