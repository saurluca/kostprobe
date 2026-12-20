import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes as T } from "parse5";
import { KpError } from "../errors.ts";

const MAX_BLOCK_DEPTH = 8;
const ID = /^[a-z0-9-]+$/;
const SCREEN_LINK = "kp:screen/";

/** Reads a twin file (`screens/…`, `blocks/…`); undefined if it doesn't exist. */
export type ReadTwin = (rel: string) => Promise<string | undefined>;

type Container = T.ParentNode;

const isElement = (n: T.Node): n is T.Element => "tagName" in n;

/** Child nodes, including a <template>'s content (Alpine's x-if and x-for live there). */
function kids(n: T.Node): T.ChildNode[] {
  if (isElement(n) && n.tagName === "template") return (n as T.Template).content.childNodes;
  return "childNodes" in n ? n.childNodes : [];
}

function* elements(n: T.Node): Generator<T.Element> {
  if (isElement(n)) yield n;
  for (const c of [...kids(n)]) yield* elements(c);
}

const attr = (el: T.Element, name: string): string | undefined =>
  el.attrs.find((a) => a.name === name)?.value;

function replaceWith(node: T.ChildNode, nodes: readonly T.ChildNode[]): void {
  const parent = node.parentNode;
  if (!parent) return;
  const siblings = kids(parent);
  for (const n of nodes) n.parentNode = parent;
  siblings.splice(siblings.indexOf(node), 1, ...nodes);
}

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** `<script>`, inline `on*=` handlers and `javascript:` URLs in agent-written HTML (hygiene only). */
export function scriptIssues(html: string): string[] {
  const out: string[] = [];
  for (const el of elements(parse(html))) {
    if (el.tagName === "script") out.push("<script> element");
    for (const a of el.attrs) {
      if (/^on/i.test(a.name)) out.push(`inline handler ${a.name}= on <${el.tagName}>`);
      if (/^\s*javascript:/i.test(a.value))
        out.push(`javascript: URL in ${a.name}= on <${el.tagName}>`);
    }
  }
  return out;
}

/** Every token of every `class` attribute (for the `off-token` rule). */
export function classTokens(html: string): string[] {
  return [...elements(parse(html))].flatMap((el) => attr(el, "class")?.split(/\s+/) ?? []);
}

/** `<meta name="kp-screen" content='{"name","route","tags"}'>` of a screen; bad values are dropped. */
export function screenMeta(html: string): { name?: string; route?: string; tags?: string[] } {
  const meta = [...elements(parse(html))].find(
    (e) => e.tagName === "meta" && attr(e, "name") === "kp-screen",
  );
  let raw: unknown;
  try {
    raw = JSON.parse(meta ? (attr(meta, "content") ?? "") : "");
  } catch {
    return {};
  }
  const m = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const tags = Array.isArray(m.tags)
    ? m.tags.filter((t) => typeof t === "string" && ID.test(t))
    : [];
  return {
    ...(typeof m.name === "string" && { name: m.name }),
    ...(typeof m.route === "string" && { route: m.route }),
    ...(tags.length > 0 && { tags }),
  };
}

export function assertNoScript(html: string, path: string): void {
  const issues = scriptIssues(html);
  if (issues.length)
    throw new KpError(
      "E_SCRIPT",
      `${path}: ${issues.join("; ")}`,
      "Remove scripts and on*= handlers; use Alpine directives (x-data, x-on, x-show) for behaviour.",
    );
}

function schemaError(message: string, chain: readonly string[]): KpError {
  return new KpError(
    "E_SCHEMA",
    message,
    `Block chain: ${chain.join(" → ")}. Flatten or break the cycle.`,
  );
}

/** Replace every `<kp-block>` under `root` with its expanded block (spec §2.2). */
async function expandBlocks(
  root: Container,
  read: ReadTwin,
  chain: readonly string[],
): Promise<void> {
  for (const child of [...kids(root)]) {
    if (!isElement(child)) continue;
    if (child.tagName !== "kp-block") {
      await expandBlocks(child, read, chain);
      continue;
    }
    const name = attr(child, "name") ?? "";
    const next = [...chain, name];
    if (!ID.test(name))
      throw schemaError(`<kp-block> needs name="<block-id>", got ${JSON.stringify(name)}`, next);
    if (chain.includes(name)) throw schemaError(`Block cycle at ${name}`, next);
    if (next.length > MAX_BLOCK_DEPTH)
      throw schemaError(`Blocks nest deeper than ${MAX_BLOCK_DEPTH}`, next);

    // The call site's children belong to the caller, so they expand in the caller's chain.
    await expandBlocks(child, read, chain);
    const path = `blocks/${name}.html`;
    const src = await read(path);
    if (src === undefined)
      throw new KpError(
        "E_NOT_FOUND",
        `Block not found: ${name}`,
        `Write ${path} with twin_write first.`,
      );
    assertNoScript(src, path);
    const values = new Map(child.attrs.map((a) => [a.name, a.value]));
    const frag = parseFragment(
      src.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, k: string) => escapeHtml(values.get(k) ?? "")),
    );
    await expandBlocks(frag, read, next);
    // The first <kp-slot> gets the children; any further slots are dropped.
    const [slot, ...extra] = [...elements(frag)].filter((e) => e.tagName === "kp-slot");
    if (slot) replaceWith(slot, kids(child));
    for (const s of extra) replaceWith(s, []);
    replaceWith(child, kids(frag));
  }
}

export interface RenderOptions {
  /** CSS for the classes used in the given HTML (the project's Tailwind). */
  css: (html: readonly string[]) => Promise<string>;
  /** Script URL of the vendored Alpine, served by the prototype port. */
  alpineSrc: string;
}

export interface Rendered {
  html: string;
  /** Screen ids that `kp:screen/` links point to but that don't exist (`broken-link`). */
  brokenLinks: string[];
}

/**
 * Render one twin screen: expand blocks, turn `kp:screen/<id>` links into relative links (so the
 * same output works for every context and for shares), and inject CSS and Alpine into `<head>`.
 */
export async function renderScreen(
  read: ReadTwin,
  screenId: string,
  opts: RenderOptions,
): Promise<Rendered> {
  const path = `screens/${screenId}.html`;
  const src = ID.test(screenId) ? await read(path) : undefined;
  if (src === undefined)
    throw new KpError(
      "E_NOT_FOUND",
      `Screen not found: ${screenId}`,
      "Check the screen id with twin_read.",
    );
  assertNoScript(src, path);
  const doc = parse(src);
  await expandBlocks(doc, read, []);

  const brokenLinks = new Set<string>();
  for (const el of elements(doc)) {
    const href =
      el.tagName === "a" || el.tagName === "area"
        ? el.attrs.find((a) => a.name === "href")
        : undefined;
    if (!href?.value.startsWith(SCREEN_LINK)) continue;
    const target = href.value.slice(SCREEN_LINK.length);
    if (!ID.test(target) || (await read(`screens/${target}.html`)) === undefined)
      brokenLinks.add(target);
    href.value = target;
  }

  // `</style` can't appear in CSS outside a string; inside one, `<\/style` means the same.
  const css = (await opts.css([serialize(doc)])).replaceAll("</style", "<\\/style");
  const head = [...elements(doc)].find((e) => e.tagName === "head");
  if (head) {
    const has = (pred: (e: T.Element) => boolean) => [...elements(head)].some(pred);
    const inject = [
      has((e) => e.tagName === "meta" && attr(e, "charset") !== undefined)
        ? ""
        : '<meta charset="utf-8">',
      has((e) => e.tagName === "meta" && attr(e, "name") === "viewport")
        ? ""
        : '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<style>${css}</style>`,
      `<script src="${escapeHtml(opts.alpineSrc)}" defer></script>`,
    ].join("");
    const nodes = kids(parseFragment(inject));
    for (const n of nodes) n.parentNode = head;
    head.childNodes.unshift(...nodes);
  }
  return { html: serialize(doc), brokenLinks: [...brokenLinks].sort() };
}
