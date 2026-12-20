import { KpError } from "../errors.ts";
import type { CheckIssue } from "../schema/tools.ts";
import { classTokens, type ReadTwin, renderScreen, scriptIssues } from "./render.ts";

/** The utility part of a class token: everything after the last variant `:` outside brackets. */
function utility(token: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ":" && depth === 0) cut = i + 1;
  }
  return token.slice(cut);
}

/**
 * The static `check` rules (spec §3, no browser): `script-tag`, `off-token`, `broken-link`, and
 * `render` for a screen that can't be rendered (a missing block). `texts` are the text files being
 * checked; `screens` are the screen ids to render through `read` (the twin with any overlay).
 */
export async function staticCheck(
  texts: readonly (readonly [path: string, text: string])[],
  read: ReadTwin,
  screens: readonly string[],
): Promise<CheckIssue[]> {
  const issues: CheckIssue[] = [];
  for (const [path, text] of texts) {
    for (const message of scriptIssues(text))
      issues.push({ severity: "error", rule: "script-tag", path, message });
    if (!path.endsWith(".html")) continue;
    const off = [...new Set(classTokens(text).filter((t) => /(^|-)\[/.test(utility(t))))];
    for (const t of off)
      issues.push({
        severity: "warn",
        rule: "off-token",
        path,
        message: `Arbitrary value ${t}: use a theme token instead.`,
      });
  }
  for (const id of new Set(screens)) {
    const path = `screens/${id}.html`;
    try {
      const { brokenLinks } = await renderScreen(read, id, { css: async () => "", alpineSrc: "" });
      for (const target of brokenLinks)
        issues.push({
          severity: "error",
          rule: "broken-link",
          path,
          message: `kp:screen/${target} points to a screen that doesn't exist.`,
        });
    } catch (e) {
      if (!(e instanceof KpError) || e.code === "E_SCHEMA") throw e;
      // E_SCRIPT here comes from a block outside `texts`; E_NOT_FOUND is a missing screen or block.
      const rule = e.code === "E_SCRIPT" ? "script-tag" : "render";
      issues.push({ severity: "error", rule, path, message: `${e.message} ${e.hint}` });
    }
  }
  return issues;
}
