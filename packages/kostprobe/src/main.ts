import { VERSION } from "./version.ts";

const USAGE = `kostprobe ${VERSION}

Usage: kostprobe <command>

Commands:
  --version   print the version
`;

export function run(argv: readonly string[]): { code: number; out: string } {
  const [cmd] = argv;
  if (cmd === "--version" || cmd === "-v") return { code: 0, out: `${VERSION}\n` };
  if (cmd === undefined || cmd === "--help" || cmd === "-h") return { code: 0, out: USAGE };
  return { code: 2, out: `Unknown command: ${cmd}\n\n${USAGE}` };
}
