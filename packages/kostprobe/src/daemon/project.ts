import { realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { KpError } from "../errors.ts";

const notFound = (from: string) =>
  new KpError(
    "E_NOT_FOUND",
    `No kostprobe/config.json in ${from} or any parent directory.`,
    "Run `kostprobe init` in the project, or pass projectRoot.",
  );

/** Walk up from `start` to the nearest directory with `kostprobe/config.json` (spec conventions). */
export async function findProject(start: string | undefined): Promise<string> {
  if (!start) throw notFound("(no directory given)");
  let dir = resolve(start);
  for (;;) {
    const ok = await stat(join(dir, "kostprobe", "config.json")).then(
      (s) => s.isFile(),
      () => false,
    );
    if (ok) return realpath(dir);
    const parent = dirname(dir);
    if (parent === dir) throw notFound(start);
    dir = parent;
  }
}

const locks = new Map<string, Promise<unknown>>();

/** Run `fn` holding the project's write lock; writes to one project never interleave. */
export function withLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(root) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => {});
  locks.set(root, tail);
  void tail.then(() => {
    if (locks.get(root) === tail) locks.delete(root);
  });
  return run;
}
