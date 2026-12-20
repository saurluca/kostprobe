import { homedir } from "node:os";
import { join } from "node:path";

/** `~/.kostprobe`, overridable with KOSTPROBE_HOME (tests). Shared by the shim and the daemon. */
export function kostprobeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.KOSTPROBE_HOME ?? join(homedir(), ".kostprobe");
}
