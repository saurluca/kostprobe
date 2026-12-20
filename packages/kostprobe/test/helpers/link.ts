import { mkdir, readdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * Give `dir` the packages of `from` (a fixture's node_modules). Each package is linked to its real
 * path: Bun's node_modules holds relative symlinks, and Windows resolves those against the link's
 * path, so linking the whole folder breaks them there.
 */
export async function linkNodeModules(from: string, dir: string): Promise<void> {
  const to = join(dir, "node_modules");
  await mkdir(to, { recursive: true });
  for (const name of await readdir(from)) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@")) {
      await mkdir(join(to, name));
      for (const sub of await readdir(join(from, name)))
        await symlink(await realpath(join(from, name, sub)), join(to, name, sub), "junction");
    } else await symlink(await realpath(join(from, name)), join(to, name), "junction");
  }
}
