# Kostprobe — specification (v1)

This is the contract between the agent, the daemon, the files and the UI. If code and spec disagree, fix one of them in the same PR. Types are written in TypeScript. The implementation defines them once as Zod schemas in `src/schema/` and generates JSON Schema from them (see [engineering.md](engineering.md) §2 and AGENTS.md).

Conventions:
- IDs are lowercase `[a-z0-9-]`.
  - Round IDs are `r-<yyyymmdd>-<xxxxxx>`, where `xxxxxx` is 6 random lowercase base32 characters (`a-z2-7`), for example `r-20261220-k3f7qa`.
  - Item IDs match `^[abc]$`. `current` is never an item ID; it names the current version.
  - Rule IDs are `t1`, `t2` … (never `r…`, which is for rounds).
- Timestamps are ISO 8601 UTC strings.
- Every on-disk JSON file and every JSONL line carries `schemaVersion: 1`. Every file schema also allows an optional `$schema?: string`, so editors can use the published JSON Schema.
- Paths in tool calls and files are POSIX, relative to `<project>/kostprobe/twin/` unless the field name says otherwise. They must start with `screens/`, `blocks/` or `assets/`. Absolute paths, `..` and anything else (for example `versions.jsonl` or `.objects/`) are rejected (`E_PATH`).
- URLs always use `127.0.0.1`, never `localhost` (which may resolve to `::1`).
- File modes (0600 files, 0700 directories) are enforced and tested on POSIX only; they are skipped on Windows.
- **Project root:** a tool call uses `projectRoot` if given, else the first `file:` MCP root of the client, else the shim's cwd. Roots are asked for only on 2025-era connections whose client declares `roots`; the 2026-07-28 protocol has no server-to-client requests, so there the cwd is used. From there the daemon walks up to the nearest directory containing `kostprobe/config.json`. If there is none: `E_NOT_FOUND`.
- **Write lock:** the daemon holds one write lock per project. All writes to a project's `kostprobe/` folder are serialised.

## 1. Project layout

```
<project>/kostprobe/
  config.json
  twin/
    screens/<screen-id>.html
    blocks/<block-id>.html
    assets/...
    versions.jsonl
    .objects/<sha256>
  rounds/<round-id>/
    round.json
    branches/<item-id>/<path under twin/>
    feedback.jsonl
  taste/
    rules.json
    taste.md          (generated, do not edit by hand)
```

`kostprobe init` creates this layout and writes `.gitignore` lines only when the user picks "lean" (`twin/.objects/`, `rounds/*/branches/`). By default everything is committed.

## 2. File formats

### 2.1 `config.json`
```ts
type Config = {
  schemaVersion: 1;
  $schema?: string;
  css: { css: string; config?: string }; // project-relative; css = the CSS entry (e.g. "src/global.css"),
                                         // config = tailwind.config.* (needed for v3)
  tailwind: "auto" | "v3" | "v4";    // auto = detect from the project's installed tailwindcss
  fonts?: { family: string; src: string; weight?: number; style?: "normal" | "italic" }[];
                                     // src = project-relative .woff2/.woff/.ttf/.otf, or an http(s)/data URL
  viewport: { width: number; height: number; deviceScaleFactor?: number }; // default 390x844 @3
  locale?: string;                   // BCP 47, used for reason-chip labels and placeholder copy
  bootstrap: "grow" | "code" | "screenshots"; // how the first twin screens are created, chosen at init; default "grow"
  share?: { adapter: "cloudflare" | "vercel"; defaultTtlHours: number };   // default 72
};
```

### 2.2 Twin screen and block HTML
- A **screen** is a complete HTML document. The daemon injects `<head>` assets: compiled CSS, fonts, Alpine and the overlay script. An agent writes only `<body>` content, optionally with `<title>` and `<meta name="kp-screen" content='{"name":"Settings","route":"/settings","tags":["settings"]}'>`. `tags` is the source for `scope.tags` in rules.
- A **block** is an HTML fragment. Use it as `<kp-block name="<block-id>" attr="value">…</kp-block>`. Inside the block, `{{attr}}` is replaced with the escaped attribute value, and `<kp-slot></kp-slot>` with the children. That is the whole templating language: no logic and no loops. Blocks may nest up to depth 8; deeper nesting or a cycle is rejected (`E_SCHEMA`, `hint` names the block chain).
- Links between screens are `<a href="kp:screen/<screen-id>">`. The daemon rewrites them per context (current version, branch or share).
- State uses Alpine only (`x-data`, `x-show`, `x-on`, `x-model`). State is in memory only: prototypes run sandboxed without `allow-same-origin`, so there is no `localStorage` and no `$persist`. No other script tags are allowed; `twin_write` rejects them (`E_SCRIPT`). This is hygiene, not a security boundary (Alpine directives such as `x-init` run JS); the boundary is the CSP sandbox and the separate origin (§4).
- Files under `assets/` are binary or text assets (fonts, images, CSS).
- **Compiled CSS** comes from the project's own `tailwindcss` (never a bundled copy), picked by its installed major version. `config.tailwind` other than `"auto"` must match it, or rendering fails with `E_TAILWIND`.
  - **v4:** the CSS entry through `@tailwindcss/node`, with class candidates from `@tailwindcss/oxide` (found in the project or next to `@tailwindcss/vite`, `postcss`, `cli` or `webpack`).
  - **v3 (3.x, NativeWind 4 included):** the project's `css.config` (none means Tailwind's defaults) with `content` replaced by the screen's HTML, run with the PostCSS that `tailwindcss` depends on. The entry gets no other PostCSS plugins, so its `@import`s are not inlined. The config is reloaded when it or a project file it requires changes. A missing config or entry is `E_NOT_FOUND`.
  - **NativeWind 4:** the project's config loads `nativewind/preset` itself (its web variant). When `nativewind/theme` resolves from the config, kostprobe replaces it with browser values: `hairlineWidth()` is `1px`; `pixelScale`, `fontScale`, `getPixelSizeForLayoutSize` and `roundToNearestPixel` give `<n>px`; `platformSelect` picks `web`, then `default`; `pixelScaleSelect` and `fontScaleSelect` pick `1`, then `default`; `platformColor` gives its last argument. Any other helper logs one warning on stderr and gives `initial`.
  - **Fonts:** `config.fonts` become `@font-face` rules appended after the compiled CSS, so they win over the entry's own rules (whose relative `url()`s don't resolve on the prototype origin). Project files are inlined as data URLs, so they also work in shares; a path outside the project or another file type is `E_PATH`, a missing file `E_NOT_FOUND`.

### 2.3 `versions.jsonl` (one line per version, append-only)
```ts
type VersionLine = {
  schemaVersion: 1;
  v: number;                          // 1, 2, 3 …
  at: string;
  roundId?: string;                   // the round that created it, if any
  files: Record<string, string>;      // path under twin/ -> sha256 of its content
  note?: string;
};
```
Each content hash is stored once at `.objects/<sha256>` (no extension). The current files in `twin/` must equal the files of the last version. If they don't (hand edits), the daemon first records them as a version with `note: "manual edit"` the next time `twin_write`, `start_round` or `merge_round` runs. An empty twin with no versions is version 0. **Rollback** is `twin_read({ version })` followed by `twin_write({ files, replace: true, note })`: it appends a new version with the old files, so history is never rewritten.

### 2.4 `round.json`
```ts
type Round = {
  schemaVersion: 1;
  $schema?: string;
  id: string;
  createdAt: string;
  status: "open" | "complete" | "cancelled" | "merged";
  title: string;                      // ≤ 80 chars
  brief: string;                      // ≤ 400 chars: what is being decided and why
  baseVersion: number;
  items: RoundItem[];                 // 1..3
  recommended: string;                // item id
  questions?: Question[];             // 0..2
  sessionLabel?: string;              // e.g. "claude-code · feature/onboarding"
  share?: { url: string; expiresAt: string };
};
type RoundItem = {
  id: string;                         // ^[abc]$
  label: string;                      // ≤ 40 chars
  bet: string;                        // ≤ 160 chars: the hypothesis this option tests
  files: Record<string, { baseHash: string | null }>; // changed or new paths under twin/; null = new file
  entry: string;                      // screen id the reviewer lands on
};
type Question =
  | { id: string; kind: "single" | "multi"; prompt: string; options: { id: string; label: string }[] }
  | { id: string; kind: "text"; prompt: string; placeholder?: string };
```
The **current version** is always shown as the reference. It is not an item.

### 2.5 `feedback.jsonl` (append-only events)
```ts
type FeedbackEvent = { schemaVersion: 1; at: string; reviewer: Reviewer } & (
  | { type: "pick"; itemId: string | "current" }
  | { type: "reason"; itemId: string; chips: string[]; note?: string }   // chips = stable chip ids; note ≤ 500 chars
  | { type: "tweak"; itemId: string; path: string; offset: number; from: string; to: string; kind: "class" | "text" }
  | { type: "answer"; questionId: string; optionIds?: string[]; text?: string }
  | { type: "submit"; direction: "on_track" | "refine" | "rethink" }
  | { type: "cancel" }
  | { type: "vote"; voteId: string; itemId: string; comment?: string }   // from share links; voteId dedupes polled votes
);
type Reviewer = { kind: "owner" } | { kind: "guest"; name: string; via: "share" };
```
- Only the owner can `pick`, `submit` and `cancel`. Guests can only `vote`.
- Events go only to an `open` round (else `E_ROUND_STATE`). `itemId` must be one of the round's items or `current`, and `questionId` one of its questions (else `E_SCHEMA`). `submit` needs a pick first (`E_ROUND_STATE`); it sets status `complete`, and `cancel` sets `cancelled`.
- Until the tweak panel lands (P3-2), the daemon rejects `tweak` events with `E_SCHEMA`, so `Result.tweaks` is always `[]`. `vote` events are never accepted over HTTP; they come only from share polling (P4-3).
- **Summary** (spec §3): `picked` is the last pick; `reasons` keeps the last reason per item; `answers[questionId]` is the last answer's `optionIds`, else its `text`; `votes` counts `vote` events per item, deduped by `voteId`. The `Result` winner is the last pick.
- Reason chips are stored as stable IDs (e.g. `too-busy`); the UI shows localised labels. The chip list is finalised after Phase 0, and this spec is updated then.

### 2.6 `rules.json`
```ts
type RulesFile = { schemaVersion: 1; $schema?: string; rules: Rule[] };
type Rule = {
  id: string;                         // "t1", "t2" …
  text: string;                       // ≤ 140 chars, imperative: "Use at most one accent colour per screen"
  why?: string;
  scope: "global" | { screens?: string[]; blocks?: string[]; tags?: string[] };
  category: "visual" | "copy" | "motion" | "flow" | "other";
  status: "proposed" | "accepted" | "rejected" | "retired";
  strength: number;                   // 0..1, stored without decay
  evidence: { roundId: string; itemId?: string; quote?: string; at: string; polarity: "for" | "against" }[];
  createdAt: string;
  lastConfirmedAt?: string;
};
type RuleView = Rule & { effectiveStrength: number; stale: boolean; conflict: boolean }; // derived on read, never stored
```
- **Strength:** a proposed rule has strength 0. Accepting it (from any other status) sets 0.6. On an accepted rule, each new "for" piece of evidence adds 0.1 and each "against" subtracts 0.2; on other rules evidence is recorded but strength stays. Always clamped to 0..1 and rounded to 3 decimals.
- **`lastConfirmedAt`:** set on accept and on each "for" piece of evidence on an accepted rule.
- **Decay:** computed on read, never stored: `effectiveStrength = strength · 0.5^(days since lastConfirmedAt / 90)` (`createdAt` if unset). An accepted rule with effective strength below 0.25 is `stale`.
- **Conflict:** an accepted rule with effective strength ≥ 0.6 that has an "against" piece of evidence newer than `lastConfirmedAt` is shown to the owner as a conflict. Conflicts are derived, not stored, and never resolved automatically.
- `taste.md` is rendered from accepted, non-stale rules, sorted by effective strength and grouped by category. Each rule is one line: `- <text> (t3, <scope>, strength 0.8, r-…)`.
  - It starts with `# Taste` and a do-not-edit line; categories are `## Visual`, `## Copy`, `## Motion`, `## Flow`, `## Other` in that order, empty ones left out. With no such rules it says `No accepted rules yet.`
  - `<scope>` is `global` or e.g. `screens: settings; tags: forms`. `strength` is the effective strength with one decimal. `r-…` is the round of the newest piece of evidence, left out if there is none.
  - The daemon rewrites it after every change to `rules.json`, so between changes it shows decay as of the last write; `get_taste` always renders at read time.

## 3. MCP tools
 The shim lists only tools the daemon implements: `check` stays unlisted until its ticket (P3-3) lands.
All tools return `structuredContent` that matches the output schema, plus one `text` block: a one-line summary, then the same JSON (for clients that ignore `structuredContent`). Errors return `isError: true` with `structuredContent: { code, message, hint }` and a text block `CODE: message` plus the hint (see §5). Every tool also accepts `projectRoot?` (see Conventions). Input is validated by the daemon, not the shim, so bad input answers `E_PATH` or `E_SCHEMA` rather than a generic MCP error.

| Tool | Input | Output |
|---|---|---|
| `start_round` | `{ title, brief, items: { id, label, bet, entry, files: TwinFile[] }[1..3], recommended, questions? }` | `{ roundId, url, warnings: CheckIssue[] }` or `E_CHECK` |
| `await_feedback` | `{ roundId, maxWaitSeconds?: number /* ≤45, default 40 */ }` | `{ status: "pending" \| "complete" \| "cancelled" \| "merged", partial?: Summary, result?: Result }` |
| `cancel_round` | `{ roundId }` | `{ status: "cancelled" }` |
| `get_round` | `{ roundId }` | `{ round: Round, summary: Summary }` |
| `list_rounds` | `{ status?, limit?: number /* default 10 */ }` | `{ rounds: { id, title, status, createdAt }[] }` |
| `merge_round` | `{ roundId, itemId? /* default = winner */ }` | `{ version: number }` or `E_BASE_CHANGED` with the conflicting paths |
| `twin_read` | `{ paths?: string[], version?: number }` | `{ version, files: TwinFile[], screens: { id, name?, route?, tags? }[], blocks: string[] }` |
| `twin_write` | `{ files: TwinFile[], note?, replace?: boolean }` | `{ version, warnings: CheckIssue[] }` |
| `get_taste` | `{ screens?: string[], category? }` | `{ markdown, rules: RuleView[] }` (accepted rules, plus proposed ones marked) |
| `propose_rules` | `{ roundId, rules: ProposedRule[1..5] }` | `{ proposed: string[] /* new rule ids */, updated: string[] /* rule ids that got evidence */ }` |
| `check` | `{ target: { path } \| { roundId, itemId } }` | `{ issues: CheckIssue[] }` |
| `screenshot` | `{ target: { path } \| { roundId, itemId } \| { url }, viewport? }` | image content (PNG) plus `{ width, height }` |
| `share_round` | `{ roundId, ttlHours? }` | `{ url, expiresAt }` or `E_NO_SHARE_ADAPTER` |

```ts
type TwinFile = { path: string; html: string } | { path: string; base64: string }; // base64 only under assets/
type ProposedRule = {
  ruleId?: string;                    // set: add evidence to this rule instead of creating one
  polarity?: "for" | "against";       // default "for"
  text?: string; why?: string; scope?: Rule["scope"]; category?: Rule["category"]; // required unless ruleId is set
  evidenceItemId?: string; quote?: string;
};
type Summary = { picked?: string; votes: Record<string, number>; reasons: { itemId: string; chips: string[]; note?: string }[]; answers: Record<string, unknown> };
type Result = Summary & {
  direction: "on_track" | "refine" | "rethink";
  winner: string | "current";
  tweaks: { path: string; from: string; to: string; kind: "class" | "text" }[]; // already applied to the winner's branch files
  guestVotes: { name: string; itemId: string; comment?: string }[];
};
type CheckIssue = { severity: "error" | "warn"; rule: string; path?: string; message: string };
```

Tool behaviour:
- **`start_round`** rejects scripts like `twin_write` (`E_SCRIPT`), then runs `check` on every item: its files laid over the twin, rendering its `entry` and its written screens. Until the browser rules land (P3-3) these are the static rules only. Issue messages start with `option <id>:`. If any issue has severity `error`, it rejects with `E_CHECK` (the issues are in `hint`) and creates no round. The agent fixes the options and calls again. Otherwise it writes the branch files, then `round.json` (`baseVersion` = the twin's last version, `baseHash` = the sha256 of the twin file now, or `null`), and returns the warnings and `url` = `http://127.0.0.1:<port>/r/<projectId>/<roundId>#t=<token>`. The token sits in the fragment, so it never reaches a server and the link opens the round view logged in.
- **`await_feedback`** returns as soon as the round is no longer `open`, or after `maxWaitSeconds` (default 40, max 45) with `pending`. `pending` and `cancelled` come with `partial`; `complete` and `merged` with `result`. If the client sent a `progressToken`, the shim sends a progress notification every 5 s (`progress` = seconds waited, `total` = `maxWaitSeconds`).
- **`cancel_round`** sets status `cancelled` and appends a `cancel` event (reviewer `owner`). Only open rounds can be cancelled (`E_ROUND_STATE`).
- **`list_rounds`** lists the project's rounds newest first (by `createdAt`), filtered by `status`, at most `limit`.
- **Submit and tweaks:** on submit, the daemon applies the winner's tweaks to that item's branch files. Tweaks on other items are discarded. `merge_round` only copies branch files into `twin/`.
- **`merge_round`** needs status `complete` (else `E_ROUND_STATE`). `itemId` must be `current` or one of the round's items (else `E_SCHEMA`). If the winner is `current`, it sets status `merged`, creates no version and returns `{ version: baseVersion }`. Otherwise it compares each of the item's paths in `twin/` now with its `baseHash` (a missing file counts as `null`); if any differ it answers `E_BASE_CHANGED`, lists them in `hint`, and changes nothing (the round stays `complete`). Then it copies the branch files into `twin/`, appends a version with `roundId`, and sets status `merged`.
- **`twin_write`** rejects `<script>` and `on*=` in any text file (and in base64 SVGs) with `E_SCRIPT` and writes nothing. Then it runs only the static `check` rules (no browser): `off-token`, `broken-link`, `render` (on the written files laid over the twin; links and blocks are rendered for written screens). Their issues come back as `warnings` (any severity) and don't stop the write, so a twin can grow one screen at a time. It then appends a version whose `files` lists every file now under `screens/`, `blocks/` and `assets/`; if nothing changed since the last version it returns that version and appends nothing. With `replace: true` the written files become the whole twin: every other file under `screens/`, `blocks/` and `assets/` is deleted, and links and blocks are checked against the written files only.
- **`twin_read`** without `paths` returns every twin file. `.html`, `.css`, `.js` and `.svg` come back as `html` (text), everything else as `base64`. A path in `paths` that doesn't exist is `E_NOT_FOUND`. `screens` lists `screens/<id>.html` with the fields of its `kp-screen` meta; `blocks` lists block ids. `version` is the last version number (0 before the first write).
- **`get_taste`** returns accepted and proposed rules (never rejected or retired) as `RuleView`s, filtered by `category` and, with `screens`, to rules that are global, name one of those screens, share a tag with their `kp-screen` meta, or are scoped to blocks (blocks aren't mapped to screens). `markdown` is `taste.md` rendered from the returned rules.
- **`propose_rules`** needs an existing round (`E_NOT_FOUND`); `evidenceItemId` must be one of its items or `current` (`E_SCHEMA`). Each entry without `ruleId` creates a `proposed` rule with the next free id and one piece of evidence (`polarity` default `for`); each with `ruleId` appends evidence to that rule (`E_NOT_FOUND` if unknown) and adjusts strength as in §2.6. All entries are applied or none. The UI is told via the `rules` SSE event.
- **`screenshot`** opens the target in a fresh browser page at `viewport`, else `config.viewport` (`deviceScaleFactor` 1 if unset), waits for `load` and captures the viewport (not the full page). `{ path }` must be a screen (`screens/<id>.html`, else `E_SCHEMA`) and is shown in context `current`; `{ roundId, itemId }` shows the item's `entry` in its branch context (an unknown item is `E_SCHEMA`). A screen that can't be rendered answers the render error (`E_NOT_FOUND`, `E_TAILWIND` …). `{ url }` must be `http(s)` on `127.0.0.1`, `localhost` or `[::1]` (else `E_SCHEMA`); a URL that doesn't load is `E_NOT_FOUND`. The result is an MCP `image` block (`image/png`), then the text block; `structuredContent` is `{ width, height }`, the PNG's size in pixels.
- **Browser:** `check` (browser rules) and `screenshot` use `playwright-core` with the system Chrome or Chromium, else Playwright's headless shell (or Chromium) for the pinned `playwright-core`. The headless shell is installed only by `kostprobe doctor`, never lazily in a tool call. If no browser is found: `E_BROWSER`.

`check` rules in v1:
- `off-token` (warn): an arbitrary value such as `p-[13px]`, or a colour outside the theme. The static check flags arbitrary values in `class` attributes only; the theme-colour check needs the compiled theme and comes with the browser rules.
- `contrast`: axe-core, WCAG AA (browser).
- `overflow`: horizontal scroll at the configured viewport (browser).
- `console-error` (browser)
- `script-tag` (error)
- `broken-link` (error): a `kp:screen/` link to a screen that doesn't exist.
- `render` (error): a screen that can't be rendered, for example a missing `<kp-block>` or entry screen.
- `near-duplicate`: items in one round whose DOM text and class sets overlap by more than 90 %.

## 4. Shim ↔ daemon HTTP API (internal)

- The base is `http://127.0.0.1:<port>`.
- **Auth:** `/api/*`, `/rpc`, `/events` and `/shutdown` require the header `Authorization: Bearer <token>` from `~/.kostprobe/daemon.json`. The static UI routes (`/`, `/r/*`, `/taste`, `/assets/*`) need no token.
- The daemon rejects a `Host` header that isn't `127.0.0.1:<port>`, and any cross-site `Origin`.
- **Errors** answer `{ ok: false, error: { code, message, hint } }` with status 404 (`E_NOT_FOUND`), 409 (`E_ROUND_STATE`), 500 (`E_DAEMON`) or 400 (everything else); a missing or wrong token is 401. A `projectId` is known once any tool has run in that project since the daemon started (it's in memory only); an unknown one is `E_NOT_FOUND`.

| Method and path | Purpose |
|---|---|
| `GET /health` | `{ ok, version, pid }` |
| `POST /rpc` | `{ tool, args, projectRoot }` returns `{ ok: true, result }` or `{ ok: false, error: { code, message, hint } }`. One endpoint for all tools, so the shim stays tiny. |
| `POST /shutdown` | `{ ok, deferred }`. Used by a shim of another version. `deferred: true` means the daemon exits later, once idle (see "Version mismatch"). |
| `GET /`, `/r/<projectId>/<roundId>`, `/taste`, `/assets/*` | UI (static, no token). Opened as `/#t=<token>`; the UI keeps the token in sessionStorage and sends it as a bearer header. No cookies. |
| `GET /api/rounds?status=` | `{ rounds: { projectId, project, id, title, status, createdAt, sessionLabel? }[] }`: rounds of all projects the daemon knows, newest first, for the inbox. `project` is the root's directory name. A bad `status` is `E_SCHEMA`. |
| `GET /api/rounds/<projectId>/<roundId>` | `RoundView` = `{ round, summary, guestVotes, project, prototypes, viewport, locale? }` (`guestVotes` as in `Result`, from `vote` events) (`project` as in the inbox; `viewport` and `locale` from `config.json`, for the phone frames and chip labels). `prototypes` maps `current` and each item id to a prototype URL: an item's is its `entry` in context `<roundId>:<itemId>`; `current`'s is the recommended item's `entry` in context `current` (a screen new in that item answers 404 there). |
| `POST /api/rounds/<projectId>/<roundId>/events` | body = a `FeedbackEvent` without `at` and `reviewer`; the daemon adds both (`reviewer: { kind: "owner" }`) and `schemaVersion`. Returns the updated `RoundView`. Rules in §2.5. |
| `GET /api/rules` | `{ projects: { projectId, project, rules: RuleView[] }[] }`: every rule (all statuses) of every project the daemon knows, for the taste page and the round view. |
| `PATCH /api/projects/<projectId>/rules/<id>` | `{ status?: "accepted" \| "rejected" \| "retired", text? }` (at least one); accept, edit, reject or retire a rule. Returns `{ rule: RuleView }`. Rules in §2.6. |
| `GET http://127.0.0.1:<protoPort>/p/<projectId>/<context>/<viewKey>/<screen-id>` (and `…/<viewKey>/assets/<path>`) | rendered prototype on the **separate prototype port**, with `Content-Security-Policy: sandbox allow-scripts; connect-src 'none'`; `context` is `v<N>`, `current`, or `r-…:<itemId>` (the item's branch files over `twin/`); `viewKey` is an HMAC of project and context with a per-launch secret, so prototypes can't be listed. The key sits in the path so that rendered links (`kp:screen/x` becomes `x`) and asset paths stay relative and work unchanged in every context and in shares. Alpine is served at `/_kp/alpine.js`. |
| `GET /events` | SSE for the UI: `event: round` with `data: { projectId, roundId, status }` whenever a round is created or gets an event or a new status, and `event: rules` with `data: { projectId }` whenever `rules.json` changes. The UI reads it with `fetch()` streaming (so it can send the bearer header), not `EventSource`, and refetches the round. |

- `projectId` is the first 12 hex characters of sha256 of the real path of the project root. It is in-memory only and never written to disk.
- **Lockfile** `~/.kostprobe/daemon.json`: `{ schemaVersion: 1, port, protoPort, pid, token, version, startedAt }`, file mode 0600 (POSIX). `KOSTPROBE_HOME` overrides `~/.kostprobe` (tests).
- **Tunnel mode:** with `KOSTPROBE_TUNNEL=1` in the daemon's environment (the shim passes its own on), the daemon opens a Cloudflare quick tunnel (`cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>`) for each port after writing the lockfile. A tunnel counts as up once cloudflared has registered a connection and the URL answers. The first lookup waits 15 s, because a lookup made earlier is cached as NXDOMAIN for about 60 s. The deadline is 90 s. `start_round` waits for the tunnels and returns `https://<ui-tunnel>/r/…#t=<token>`. Prototype URLs in round views use the prototype tunnel, and the UI's CSP `frame-src` allows both prototype origins. Through a tunnel the UI polls every 2 s instead of streaming `/events`, since quick tunnels don't stream responses. cloudflared comes from `KOSTPROBE_CLOUDFLARED`, PATH, or `~/.kostprobe/bin/`. Otherwise a pinned Linux build is downloaded there and SHA-256-checked. Failures are `E_TUNNEL`; the daemon keeps serving locally. Tunnels close with the daemon.
- **State:** files are the source of truth. The daemon's memory is a cache only.
- **Start-up:**
  1. The shim reads the lockfile and calls `/health`.
  2. If that fails, it creates `daemon.lock` with `O_EXCL`, spawns `kostprobe daemon` detached (output to `~/.kostprobe/daemon.log`), polls `/health` for up to 5 s, then removes `daemon.lock`. A shim that finds a fresh `daemon.lock` waits for the other shim's daemon instead.
  3. A `daemon.lock` older than 10 s is stale.
- **Version mismatch:** the shim calls `POST /shutdown`. The daemon exits once no round is open, no request is in flight and the last request is more than 2 s old; it removes the lockfile only if the lockfile is still its own. While the reply says `deferred`, the shim keeps using the old daemon; otherwise it waits for it to exit and starts a new one.

## 5. Error codes

| Code | When |
|---|---|
| `E_PATH` | absolute path, `..`, a path that doesn't start with `screens/`, `blocks/` or `assets/`, or a file type outside the allow-list (engineering.md §6.7) |
| `E_SCRIPT` | `<script>` or an inline `on*=` handler in an agent-written file |
| `E_SCHEMA` | the input fails validation (including block nesting deeper than 8 or a block cycle); `hint` names the field |
| `E_NOT_FOUND` | unknown round, screen, version or rule, or no `kostprobe/config.json` above the project root |
| `E_ROUND_STATE` | e.g. merging an open round, cancelling a closed one, or picking in a closed one |
| `E_BASE_CHANGED` | a twin file changed after the branch was made; `hint` lists the paths |
| `E_CHECK` | `start_round` found `error`-severity check issues; `hint` lists them |
| `E_TAILWIND` | Tailwind isn't found in the project, or the version is unsupported; `hint` names the supported versions |
| `E_BROWSER` | no Chrome and no headless shell; `hint` says to run `kostprobe doctor` |
| `E_NO_SHARE_ADAPTER` | `share_round` called without `kostprobe connect` |
| `E_SHARE` | the share host refused or failed a request (bad token, missing permission, no workers.dev subdomain, several accounts and no `CLOUDFLARE_ACCOUNT_ID`, network); `hint` says what to fix |
| `E_TUNNEL` | tunnel mode (`KOSTPROBE_TUNNEL=1`) couldn't get or start `cloudflared`, or no tunnel came up; `hint` says to check the network or unset the variable |
| `E_DAEMON` | the daemon can't be started; `hint` points to `kostprobe doctor` |

## 6. Review UI behaviour

- **Inbox (`/`):** open rounds of all projects, newest first, each showing its project name and `sessionLabel`. A new round shows a browser notification if permission was granted.
- **Round view (`/r/<projectId>/<roundId>`):**
  - The brief sits on top.
  - Columns: **Current** first, then items in a shuffled order seeded deterministically from the round ID, with the recommended one marked "Agent's pick". Every column is a clickable prototype in a phone frame at `config.viewport`.
  - Under each column: reason chips (e.g. `too-busy`, `too-plain`, `off-brand`, `unclear`, `copy`, `love-it`, labels localised by `config.locale`) and an optional note.
  - The bottom bar has Pick (required) and Direction (on track / refine / rethink; default `on_track` when the agent's pick wins, otherwise `refine`), then Submit. A Cancel button closes the round without a decision (`cancel` event).
  - After submit, the brief is followed by **Rules from this round**: every rule with evidence from this round, live as the agent proposes them, each with Accept / Edit / Reject (Edit on a proposed rule saves the text and accepts it). Until the first one arrives it says it is waiting for the agent.
  - Keys: `1`–`4` focus a column, `Enter` picks the focused one, `R` opens the note, `T` toggles the tweak panel, `S` shares, `Cmd/Ctrl+Enter` submits.
- **Tweak panel:**
  - Click an element to see its Tailwind classes grouped as spacing, size, colour, type, radius and other.
  - Each group steps through the theme scale with `←`/`→`. Text nodes can be edited in place.
  - Every change is applied live in the preview and recorded as a `tweak` event. On submit, the daemon writes the winner's tweaks into its branch files; tweaks on other items are discarded.
- **Taste (`/taste`):** one section per known project. Proposed rules at the top, with Accept / Edit / Reject. After that come conflicts, then accepted rules by category, and stale rules collapsed at the bottom; accepted rules have Edit / Retire. Each rule states its status in words (e.g. "Accepted · strength 0.6", "Conflict: …"). Rejected and retired rules are not shown.
- **Shared page:** the round view without the tweak panel, Submit or Cancel, with a name field (stored in localStorage on the vote page's origin), a vote button per column and a comment field. It shows "Thanks, <name>. The owner will decide." after voting. Served by the Worker (§7), not the review UI.
- **Guest votes in the round view:** a shared round shows its share link and expiry under the brief, and each column lists its guest votes (count, names, comments). Guest votes advise; only the owner picks and submits.
- **Accessibility:** everything works by keyboard with a visible focus ring, status is never shown by colour alone, and the UI meets WCAG AA contrast and respects `prefers-reduced-motion`.

## 7. Share Worker

- **Routes** (all on `workerUrl`; `<token>` is 128 random bits as 32 hex):
  - `GET /s/<token>/` serves the vote page (`/s/<token>` redirects there), with `CSP: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'`, its script and style at `/_kp/vote.js` and `/_kp/vote.css`.
  - `POST /s/<token>/vote` takes `{ name ≤ 40, itemId, comment ≤ 500 }` (`itemId` one of the shared columns) and answers `201 { ok, voteId }`; a present `Origin` other than the Worker's own (including a sandboxed prototype's `null`) is 403.
  - `GET /api/votes?round=<id>` returns `{ votes: { voteId, itemId, name, comment?, at }[] }`, oldest first.
  - `PUT /api/shares/<token>` with `{ roundId, expiresAt, page }` registers a share or extends it; `page` is what the vote page shows: `{ title, brief, viewport: { width, height }, columns: { id, label, bet, entry, recommended? }[] }` (columns `current` first, then the items).
  - `/api/*` needs `Authorization: Bearer <ownerSecret>` (the Worker's `OWNER_SECRET`), else 401.
  - `GET /p/<token>/<context>/<screen-id>` and `/p/<token>/<context>/assets/<path>` serve the shared prototype files; `context` is `current` or an item id. `/_kp/alpine.js` serves Alpine.
- **Prototypes:** served from the Worker's own hostname (workers.dev gives a Worker one), with the same `Content-Security-Policy: sandbox allow-scripts; connect-src 'none'` as locally. Without `allow-same-origin` the browser runs them in an opaque origin, so prototype JS can't read the vote page's storage, can't fetch, and a vote it posts carries `Origin: null` and is refused. The vote page frames them with `sandbox="allow-scripts"` too.
- **Static assets:** the uploaded files are `/<token>/<context>/screens/<id>.html`, `/<token>/<context>/assets/<path>` and `/_kp/alpine.js`, served only through the Worker (assets config `run_worker_first: true`, `html_handling` and `not_found_handling` `none`), so an expired or unknown token never reaches them.
- **Metadata and expiry:** share metadata (token, round, `expiresAt`, `page`) lives in D1. There is no static `manifest.json` (it would leak tokens). The Worker returns 410 once a share has expired (on the page, the vote and the prototypes). The Worker creates its tables itself (`CREATE TABLE IF NOT EXISTS`, once per isolate), so `kostprobe connect` only creates the database.
- **Uploads:** `share_round` renders every screen of `current` and of each item (branch over `twin/`) with the project's compiled Tailwind CSS and fonts inlined, into `~/.kostprobe/shares/<token>/files/`, plus `meta.json` (`{ schemaVersion, token, roundId, projectRoot, expiresAt, page }`, format `localShare`). Each upload replaces the whole asset set, so it re-includes the files of all live shares and deletes expired share folders. It uses the Workers static-assets direct upload (upload session with a manifest of SHA-256 hashes; only the hashes Cloudflare asks for are uploaded, so unchanged files never go up twice), then re-uploads the Worker script (`dist/worker/worker.js`) with the new assets, an `ASSETS` binding and `keep_bindings: ["d1", "secret_text"]`, then calls `PUT /api/shares/<token>`. Uploads are serialized in the daemon. Re-sharing a round while its link is live keeps the token and sets a new `expiresAt` (`ttlHours`, else `config.share.defaultTtlHours`, else 72). The round's `share` field gets `{ url: "<workerUrl>/s/<token>/", expiresAt }`.
- **Errors:** not connected (no `share.json` or no token) is `E_NO_SHARE_ADAPTER`; a round that isn't open is `E_ROUND_STATE`; any Cloudflare or Worker failure (401/403 token, API error, network) is `E_SHARE`.
- **Guest votes:** while a shared round is open, the daemon polls `/api/votes` every 30 s (for every round with a local share folder) and appends `vote` events with `reviewer: { kind: "guest", name, via: "share" }`, deduped by `voteId`; votes for unknown items are dropped. Polling reads only `share.json` (no keychain). Failures are logged to stderr and retried on the next poll.
- **Local stand-in:** `KOSTPROBE_CLOUDFLARE_API` replaces the Cloudflare API base for the daemon, and `workerUrl` may be `http://127.0.0.1` or `http://localhost` (with a port), so tests run the Worker in Miniflare (`packages/worker/test/local.ts`) without an account.
- **Provisioning:** `kostprobe connect cloudflare` creates (or reuses) one D1 database `kostprobe` and uploads one Worker script `kostprobe` (ES module `worker.js`, shipped in the package as `dist/worker/worker.js`) through the Cloudflare REST API, with the bindings `DB` (D1) and `OWNER_SECRET` (secret text), and enables it on `https://kostprobe.<subdomain>.workers.dev`.
- **Connection file** `~/.kostprobe/share.json`, mode 0600 (POSIX): `{ schemaVersion: 1, adapter: "cloudflare", accountId, workerName, workerUrl, d1DatabaseId, ownerSecret, apiToken?, connectedAt }`. `ownerSecret` is 32 random bytes, base64url. `apiToken` is present only when the OS keychain is unavailable; otherwise the token is in the keychain (service `kostprobe`, entry `cloudflare-api-token`; on Linux only the Secret Service counts). Code reads it through `readShareTarget(home)` (`src/share-target.ts`), which is `E_NO_SHARE_ADAPTER` when the file or the token is missing.
- **Abuse limits:**
  - at most 50 votes per token per hour per IP hash,
  - names and comments stored as plain text and rendered escaped,
  - no cookies.

## 8. CLI

| Command | Does |
|---|---|
| `kostprobe mcp` | Run the stdio shim (this is what MCP configs call) |
| `kostprobe daemon` | Run the daemon in the foreground (debugging) |
| `kostprobe init [--lean] [--yes]` | Create `kostprobe/`, detect Tailwind and fonts, write the skill (to `.agents/skills/`, and to `.claude/skills/` unless the Claude Code plugin is installed), the AGENTS.md section and (with `--lean`) `.gitignore` lines, after showing a diff and asking; print MCP config snippets. See the notes below |
| `kostprobe open [roundId]` | Open the UI |
| `kostprobe connect cloudflare\|vercel` | Store the token in the keychain and provision the Worker and D1 |
| `kostprobe doctor` | Check Node, Tailwind detection, daemon, lockfile, browser (the path found, or ✗), keychain and share adapter; install the headless shell if no browser is found |
| `kostprobe migrate` | Upgrade on-disk files to the current `schemaVersion` |

`kostprobe connect cloudflare` details:
- **Token:** from `CLOUDFLARE_API_TOKEN`, else the stored token (a re-run), else a hidden prompt on a TTY. Without any of them it is `E_SHARE`. The token needs Account › Workers Scripts: Edit and Account › D1: Edit. It is stored only after provisioning succeeded.
- **Account:** `CLOUDFLARE_ACCOUNT_ID`, else the one from `share.json`, else the token's only account; several accounts without a choice are `E_SHARE`.
- **Idempotent:** a re-run reuses the database, the owner secret (same account) and the stored token, and uploads the Worker again. There is nothing to confirm, so there is no `--yes`.
- **Keychain fallback:** if the OS keychain can't store the token (for example headless Linux), it goes into `share.json` and a warning is printed.

`kostprobe init` details:
- **Detection:** `tailwindcss` is resolved from the project like Node would; 3.x and 4.x are accepted, anything else is `E_TAILWIND`. The CSS entry is the first `.css` file (depth ≤ 4, skipping dot folders, `node_modules` and build output) that contains `@import "tailwindcss"` or `@tailwind`; none is `E_TAILWIND`. For v3, `css.config` is the `tailwind.config.*` in the project root. `fonts` come from `@font-face` rules with a local `url()` in the entry. `tailwind` is written as `"auto"`.
- **Idempotent:** an existing `config.json` is kept as is; the skill files are overwritten with the shipped copy; `.gitignore` lines and the AGENTS.md section (between `<!-- kostprobe:begin -->` and `<!-- kostprobe:end -->`) are never duplicated.
- **Asking:** the AGENTS.md change is shown as a diff and applied after `y` on a TTY, or directly with `--yes`. Without a TTY and without `--yes` it is shown and skipped.
- **Claude Code plugin detection:** the plugin counts as installed when `enabledPlugins` has a `kostprobe@…` key set to `true` in the project's `.claude/settings.json` or `.claude/settings.local.json`, or in the user's `settings.json` (`$CLAUDE_CONFIG_DIR`, default `~/.claude`).
