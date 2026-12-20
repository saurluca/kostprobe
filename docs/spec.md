# Kostprobe — specification (v1)

This is the contract between the agent, the daemon, the files and the UI. If code and spec disagree, fix one of them in the same PR. Types are written in TypeScript. The implementation defines them once as Zod schemas in `src/schema/` and generates JSON Schema from them (see [architecture.md](architecture.md) D2 and AGENTS.md).

Conventions:
- IDs are lowercase `[a-z0-9-]`. Round IDs are `r-<yyyymmdd>-<6 random base32>`, for example `r-20261220-k3f9qa`.
- Timestamps are ISO 8601 UTC strings.
- Every on-disk JSON file and every JSONL line carries `schemaVersion: 1`.
- Paths in tool calls and files are POSIX, relative to `<project>/kostprobe/twin/` unless the field name says otherwise. Absolute paths and `..` are rejected (`E_PATH`).

## 1. Project layout

```
<project>/kostprobe/
  config.json
  twin/
    screens/<screen-id>.html
    blocks/<block-id>.html
    assets/...
    versions.jsonl
    .objects/<sha256>.html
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
  css: { entry: string };            // project-relative, e.g. "src/global.css" (v4) or "tailwind.config.js" (v3)
  tailwind: "auto" | "v3" | "v4";    // auto = detect from the project's installed tailwindcss
  fonts?: { family: string; src: string; weight?: number; style?: "normal" | "italic" }[];
  viewport: { width: number; height: number; deviceScaleFactor?: number }; // default 390x844 @3
  locale?: string;                   // BCP 47, used for reason-chip language and placeholder copy
  bootstrap: "grow" | "code" | "screenshots"; // how the first twin screens are created, chosen at init; default "grow"
  share?: { adapter: "cloudflare" | "vercel"; defaultTtlHours: number };   // default 72
};
```

### 2.2 Twin screen and block HTML
- A **screen** is a complete HTML document. The daemon injects `<head>` assets: compiled CSS, fonts, Alpine and the overlay script. An agent writes only `<body>` content, optionally with `<title>` and `<meta name="kp-screen" content='{"name":"Settings","route":"/settings"}'>`.
- A **block** is an HTML fragment. Use it as `<kp-block name="<block-id>" attr="value">…</kp-block>`. Inside the block, `{{attr}}` is replaced with the escaped attribute value, and `<kp-slot></kp-slot>` with the children. That is the whole templating language: no logic and no loops.
- Links between screens are `<a href="kp:screen/<screen-id>">`. The daemon rewrites them per context (current version, branch or share).
- State uses Alpine only (`x-data`, `x-show`, `x-on`, `x-model`, `$persist`). No other script tags are allowed; `twin_write` rejects them (`E_SCRIPT`).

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
Each content hash is stored once at `.objects/<sha256>.html`. The current files in `twin/` must equal the files of the last version. If they don't (hand edits), the daemon creates a version with `note: "manual edit"` on the next write.

### 2.4 `round.json`
```ts
type Round = {
  schemaVersion: 1;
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
  id: string;                         // "a", "b", "c"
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
  | { type: "reason"; itemId: string; chips: string[]; note?: string }   // note ≤ 500 chars
  | { type: "tweak"; itemId: string; path: string; offset: number; from: string; to: string; kind: "class" | "text" }
  | { type: "answer"; questionId: string; optionIds?: string[]; text?: string }
  | { type: "submit"; direction: "on_track" | "refine" | "rethink" }
  | { type: "vote"; itemId: string; comment?: string }                   // from share links
);
type Reviewer = { kind: "owner" } | { kind: "guest"; name: string; via: "share" };
```
Only the owner can `pick` and `submit`. Guests can only `vote`.

### 2.6 `rules.json`
```ts
type RulesFile = { schemaVersion: 1; rules: Rule[] };
type Rule = {
  id: string;                         // "r1", "r2" …
  text: string;                       // ≤ 140 chars, imperative: "Use at most one accent colour per screen"
  why?: string;
  scope: "global" | { screens?: string[]; blocks?: string[]; tags?: string[] };
  category: "visual" | "copy" | "motion" | "flow" | "other";
  status: "proposed" | "accepted" | "rejected" | "stale" | "retired";
  strength: number;                   // 0..1
  evidence: { roundId: string; itemId?: string; quote?: string; at: string; polarity: "for" | "against" }[];
  createdAt: string;
  lastConfirmedAt?: string;
};
```
- **Strength:** starts at 0.6 when a rule is accepted, +0.1 for each new "for" piece of evidence (max 1), and −0.2 for each "against".
- **Decay:** strength halves every 90 days since `lastConfirmedAt`. Below 0.25 an accepted rule becomes `stale`.
- **Contradiction:** an "against" piece of evidence on a rule with strength ≥ 0.6 is shown to the owner as a conflict. It is never resolved automatically.
- `taste.md` is rendered from accepted rules, sorted by strength and grouped by category. Each rule is one line: `- <text> (<scope>, strength 0.8, r-… )`.

## 3. MCP tools

All tools return `structuredContent` that matches the output schema, plus a short `text` summary. Errors return `isError: true` with `{ code, message, hint }` (see §5).

| Tool | Input | Output |
|---|---|---|
| `start_round` | `{ title, brief, items: { id, label, bet, entry, files: { path, html }[] }[1..3], recommended, questions?, projectRoot? }` | `{ roundId, url, warnings: CheckIssue[] }` |
| `await_feedback` | `{ roundId, maxWaitSeconds?: number /* ≤45, default 40 */ }` | `{ status: "pending" \| "complete" \| "cancelled", partial?: Summary, result?: Result }` |
| `get_round` | `{ roundId }` | `{ round: Round, summary: Summary }` |
| `list_rounds` | `{ status?, limit?: number /* default 10 */ }` | `{ rounds: { id, title, status, createdAt }[] }` |
| `merge_round` | `{ roundId, itemId? /* default = picked */ }` | `{ version: number }` or `E_BASE_CHANGED` with the conflicting paths |
| `twin_read` | `{ paths?: string[], version?: number }` | `{ version, files: { path, html }[], screens: { id, name?, route? }[], blocks: string[] }` |
| `twin_write` | `{ files: { path, html }[], note? }` | `{ version, warnings: CheckIssue[] }` |
| `get_taste` | `{ screens?: string[], category? }` | `{ markdown, rules: Rule[] }` (accepted rules, plus proposed ones marked) |
| `propose_rules` | `{ roundId, rules: { text, why?, scope, category, evidenceItemId?, quote? }[1..5] }` | `{ proposed: string[] /* rule ids */ }` |
| `check` | `{ target: { path } \| { roundId, itemId } }` | `{ issues: CheckIssue[] }` |
| `screenshot` | `{ target: { path } \| { roundId, itemId } \| { url }, viewport? }` | image content (PNG) plus `{ width, height }` |
| `share_round` | `{ roundId, ttlHours? }` | `{ url, expiresAt }` or `E_NO_SHARE_ADAPTER` |

```ts
type Summary = { picked?: string; votes: Record<string, number>; reasons: { itemId: string; chips: string[]; note?: string }[]; answers: Record<string, unknown> };
type Result = Summary & {
  direction: "on_track" | "refine" | "rethink";
  winner: string | "current";
  tweaks: { path: string; from: string; to: string; kind: "class" | "text" }[];
  guestVotes: { name: string; itemId: string; comment?: string }[];
};
type CheckIssue = { severity: "error" | "warn"; rule: string; path?: string; message: string };
```

`check` rules in v1:
- `off-token`: an arbitrary value such as `p-[13px]`, or a colour outside the theme.
- `contrast`: axe-core, WCAG AA.
- `overflow`: horizontal scroll at the configured viewport.
- `console-error`
- `script-tag`
- `broken-link`: a `kp:screen/` link to a screen that doesn't exist.
- `near-duplicate`: items in one round whose DOM text and class sets overlap by more than 90 %.

## 4. Shim ↔ daemon HTTP API (internal)

- The base is `http://127.0.0.1:<port>`. Every request needs the header `Authorization: Bearer <token>` from `~/.kostprobe/daemon.json`.
- The daemon rejects a `Host` header that isn't `127.0.0.1:<port>` or `localhost:<port>`, and any cross-site `Origin`.

| Method and path | Purpose |
|---|---|
| `GET /health` | `{ ok, version, pid }` |
| `POST /rpc` | `{ tool, args, projectRoot }` returns the tool output. One endpoint for all tools, so the shim stays tiny. |
| `GET /` and `/r/<roundId>` | UI. Opened as `/#t=<token>`; the UI keeps the token in sessionStorage and sends it as a bearer header. No cookies. |
| `GET http://127.0.0.1:<protoPort>/p/<projectId>/<context>/<screen-id>?k=<viewKey>` | rendered prototype on the **separate prototype port**, with a CSP sandbox header; `context` is `v<N>`, `current`, or `r-…:<itemId>`; `viewKey` is a per-round HMAC so prototypes can't be listed |
| `GET /events` | SSE for the UI (round created or updated) |

- `projectId` is the first 12 hex characters of sha256 of the real path of the project root. It is in-memory only and never written to disk.
- **Lockfile** `~/.kostprobe/daemon.json`: `{ schemaVersion: 1, port, protoPort, pid, token, version, startedAt }`, file mode 0600. `KOSTPROBE_HOME` overrides `~/.kostprobe` (tests).
- **Start-up:**
  1. The shim reads the lockfile and calls `/health`.
  2. If that fails, it creates `daemon.lock` with `O_EXCL`, spawns `kostprobe daemon` detached, polls `/health` for up to 5 s, then removes `daemon.lock`.
  3. A `daemon.lock` older than 10 s is stale.
- **Version mismatch:** the shim asks the daemon to restart. The daemon does it once no round is open and the last request is more than 2 s old.

## 5. Error codes

| Code | When |
|---|---|
| `E_PATH` | absolute path, `..`, or a path outside `twin/` |
| `E_SCRIPT` | `<script>` or an inline `on*=` handler in an agent-written file |
| `E_SCHEMA` | the input fails validation; `hint` names the field |
| `E_NOT_FOUND` | unknown round, screen or version |
| `E_ROUND_STATE` | e.g. merging an open round, or picking in a closed one |
| `E_BASE_CHANGED` | a twin file changed after the branch was made; `hint` lists the paths |
| `E_TAILWIND` | Tailwind isn't found in the project, or the version is unsupported; `hint` names the supported versions |
| `E_NO_SHARE_ADAPTER` | `share_round` called without `kostprobe connect` |
| `E_DAEMON` | the daemon can't be started; `hint` points to `kostprobe doctor` |

## 6. Review UI behaviour

- **Inbox (`/`):** open rounds of all projects, newest first, each showing its project name and `sessionLabel`. A new round shows a browser notification if permission was granted.
- **Round view (`/r/<id>`):**
  - The brief sits on top.
  - Columns: **Current** first, then items in random order, with the recommended one marked "Agent's pick". Every column is a clickable prototype in a phone frame at `config.viewport`.
  - Under each column: reason chips (e.g. `too busy`, `too plain`, `off-brand`, `unclear`, `copy`, `love it`, localised by `config.locale`) and an optional note.
  - The bottom bar has Pick (required) and Direction (on track / refine / rethink; default `on_track` when the agent's pick wins, otherwise `refine`), then Submit.
  - Keys: `1`–`4` focus a column, `Enter` picks the focused one, `R` opens the note, `T` toggles the tweak panel, `S` shares, `Cmd/Ctrl+Enter` submits.
- **Tweak panel:**
  - Click an element to see its Tailwind classes grouped as spacing, size, colour, type, radius and other.
  - Each group steps through the theme scale with `←`/`→`. Text nodes can be edited in place.
  - Every change is applied live and recorded as a `tweak` event. On submit, tweaks on the winner are written into the branch files, so the merge carries them.
- **Taste (`/taste`):** proposed rules at the top, with Accept / Edit / Reject. After that come conflicts, then accepted rules by category, and stale rules collapsed at the bottom.
- **Shared page:** the round view without the tweak panel or Submit, with a name field (stored in localStorage), a vote button per column and a comment field. It shows "Thanks, X will decide" after voting.
- **Accessibility:** everything works by keyboard with a visible focus ring, status is never shown by colour alone, and the UI meets WCAG AA contrast and respects `prefers-reduced-motion`.

## 7. Share Worker

- **Routes:** `GET /s/<token>/...` serves static assets, `POST /s/<token>/vote` takes `{ name ≤ 40, itemId, comment ≤ 500 }`, and `GET /api/votes?round=<id>` returns votes (it requires the owner's API secret).
- **Expiry:** `manifest.json` maps each token to `expiresAt`; the Worker returns 410 once a share has expired, and `kostprobe` removes expired prefixes on the next share.
- **Abuse limits:**
  - at most 50 votes per token per hour per IP hash,
  - names and comments stored as plain text and rendered escaped,
  - no cookies.

## 8. CLI

| Command | Does |
|---|---|
| `kostprobe mcp` | Run the stdio shim (this is what MCP configs call) |
| `kostprobe daemon` | Run the daemon in the foreground (debugging) |
| `kostprobe init [--lean]` | Create `kostprobe/`, detect Tailwind and fonts, write the skill and the AGENTS.md pointer, print MCP config snippets |
| `kostprobe open [roundId]` | Open the UI |
| `kostprobe connect cloudflare\|vercel` | Store the token in the keychain and provision the Worker and D1 |
| `kostprobe doctor` | Check Node, Tailwind detection, daemon, lockfile, Chrome, keychain and share adapter |
| `kostprobe migrate` | Upgrade on-disk files to the current `schemaVersion` |
