# Kostprobe — technical architecture (v0)

Status: proposal, 20 Dec 2026. Based on [prd.md](prd.md) and the research in the sources at the end. Where a fact comes from a third party, the text says so.

## 1. Overview

```
 Claude Code ─┐                                   ┌─ Browser tab (review UI, primary)
 Codex ───────┼─ stdio ─► kostprobe mcp (shim) ─HTTP─► kostprobe daemon ──┤
 Cursor ──────┘   one per agent session            one per user, 127.0.0.1  └─ MCP Apps card (later)
                                                        │
                                   reads/writes plain files in each project's kostprobe/ folder
                                                        │
                                    optional: share adapter ─► Cloudflare Worker (or Vercel)
```

- **Shim:** a tiny stdio MCP server per agent session. It finds or starts the daemon and forwards each tool call along with the project root.
- **Daemon:** one per user. It serves the review UI, compiles Tailwind, renders prototypes, and holds open rounds in memory. It owns no state: everything lives in repo files, so a crash loses nothing.
- **Review UI:** a prebuilt Vite + Preact bundle, served by the daemon. One "inbox" tab for all sessions and projects.

## 2. Key decisions

| # | Decision | Why | Rejected |
|---|---|---|---|
| D1 | **TypeScript on Node ≥22.12** (Node 20 is EOL since Apr 2026), distributed via npm (`npx -y kostprobe mcp`). Bun binaries later. Tooling: see [engineering.md](engineering.md). | Every agent user has Node; Tailwind config and Playwright are JS; MCP SDK v2 is the reference. | Rust (has to call Node for Tailwind anyway), Node SEA (experimental). |
| D2 | **MCP SDK v2** (`@modelcontextprotocol/server`, 2026-07-28 spec), stdio transport. | Current SDK; v1 only gets fixes. | v1 SDK, SSE. |
| D3 | **Async rounds**: `start_round` returns at once; `await_feedback` returns within **~45 s** with `pending` + partial results and the agent calls again. Send progress notifications when a token is given. | Timeouts differ: Cursor CLI ~60 s, Codex 60–300 s. Only Claude Code supports MCP Tasks. | One blocking call (TasteLab), Tasks as the core path. |
| D4 | **Shared daemon via lockfile** `~/.kostprobe/daemon.json` `{port,pid,token,version}`; the shim spawns it detached if it's missing. Binds 127.0.0.1, checks the Host header, requires a per-launch token. | Parallel sessions share one tab; no port clashes. | One server per session (TasteLab's default). |
| D5 | **Browser tab is the primary surface**; MCP Apps "round card" later. | The Claude Code CLI and Codex TUI don't render MCP Apps; two prototypes don't fit a host-sized iframe. | MCP Apps first. |
| D6 | **Prototype format: one HTML file per screen** with Tailwind classes, `<a href>` between screens, vendored **Alpine.js** for local state. | One file per screen fits "branch only the affected screen"; no build step; LLMs write it easily. | Hash-route SPA, a JSX build. |
| D7 | **Blocks** as `<kp-block name="card" title="…">slot</kp-block>`, expanded by the daemon at serve and export time. | Maps to React later (block = component, attributes = props, slot = children). | Shadow-DOM web components (they block Tailwind), Nunjucks (breaks source mapping). |
| D8 | **Tailwind compiled on the server with the project's own install** (`createRequire(projectRoot)`): v4 through `@tailwindcss/node` `compile()`/`build()`, v3 through PostCSS with raw content. NativeWind v4 preset through the v3 path. | Same version and theme as the app; ~100 ms full build, <5 ms incremental (Tailwind's own benchmark). | Browser build (no config, no plugins), bundling our own Tailwind. |
| D9 | **Tweaks as class diffs**: parse5 source offsets injected as `data-kp-src` at serve time only; edits resolved with `tailwind-merge`, written with `magic-string`; sliders step through the theme scale. | Minimal, reviewable diffs; values stay on-token. | Free CSS edits, ids written to disk. |
| D10 | **Versioning in plain files**: a hash manifest plus content-addressed objects plus per-round branch copies. Committed with normal git. | Readable diffs in PRs, survives clones. | isomorphic-git hidden refs (not pushed, lost on clone), auto-commits. |
| D11 | **Sharing: a Cloudflare Workers static-assets adapter** (documented upload API), one Worker per user, shares under `/s/<128-bit token>/`, votes in D1. Vercel as the second adapter. Token in the OS keychain via `@napi-rs/keyring`, with a 0600-file fallback. | Free tier fits; Pages upload is undocumented; Vercel Hobby keeps only 3 deployments per project (Sept 2026). | Netlify (credits), a tunnel. |
| D12 | **Screenshots and checks: `playwright-core` with the system Chrome**, lazy `chromium-headless-shell` (~100 MB) if Chrome is missing; axe-core for contrast. | Device emulation, auto-waiting. | Puppeteer, raw CDP. |
| D13 | **Agent guidance**: MCP `instructions` (key rules in the first 512 characters, ≤4,096 in total), one `SKILL.md` that `init` writes to `.agents/skills/` and `.claude/skills/`, a Claude Code plugin in the repo, and a 3-line AGENTS.md pointer. | Covers Claude Code, Codex and Cursor. | Duplicating the skill via MCP and the plugin at once (it shows up twice). |

## 3. Repo files (in the user's project)

```
kostprobe/
  config.json                 tailwind entry, fonts, viewport, locale, share adapter name
  twin/
    screens/<screen>.html     current version, one file per screen
    blocks/<block>.html
    assets/                   fonts (@font-face generated), images
    versions.jsonl            {v, at, round?, files:{path:hash}, note}
    .objects/<hash>.html      every past file content, stored once
  rounds/<round-id>/
    round.json                brief, items, recommended pick, base version
    branches/<A|B>/<screen>.html   only the affected files, each with its base hash
    feedback.jsonl            append-only events (vote, reason, tweak, note, reviewer)
  taste/
    rules.json                {id, rule, scope, status, strength, evidence[], last_confirmed}
    taste.md                  rendered view, the file agents read
```

- `.objects/` and `rounds/*/branches/` can be gitignored if the user wants lean diffs. The default is to commit them, so history travels with the repo.
- **Merge:** copy the winning branch's files into `twin/`, then append a version. If the base hash changed in the meantime, the agent is asked to rebase. There are no three-way merges.

## 4. MCP tools (v1)

| Tool | Purpose |
|---|---|
| `start_round({title, brief, items[1..3], recommended, questions?})` | Opens a round, returns `{round_id, url}` at once. Items reference twin screens or branch files. |
| `await_feedback({round_id})` | Returns within ~45 s: `pending` (with partial results) or `complete` (winner, reasons, tweak diffs, copy diffs, votes). |
| `twin_read({paths?})` / `twin_write({files})` | Read and write twin screens, blocks and branch files. `twin_write` validates the HTML and returns compile warnings. |
| `merge_round({round_id, winner})` | Merges the winner and creates a version. |
| `get_taste({scope?})` | Returns the rules relevant to a screen or the whole app. |
| `propose_rules({round_id, rules[]})` | Shows candidate rules to the human for one-tap confirmation. |
| `check({target})` | Off-token values, contrast, overflow at the viewport, console errors, near-duplicate variants. |
| `screenshot({target, viewport?})` | Image of a twin screen, branch or URL. Used for the verify step against the real app. |
| `share_round({round_id, ttl})` | Opt-in; returns an expiring link. Fails clearly if no adapter is connected. |
| `bootstrap({mode: code\|screenshots\|grow})` | Guides the agent through creating the first twin. Mostly instructions plus `twin_write`. |

## 5. Review UI

- **Inbox:** open rounds from all sessions, newest first.
- **Round view:** the current version next to 1–2 branches in phone frames, all clickable. The recommended pick is marked. Keyboard: `1/2` pick, `R` reason chips, `T` tweak, `S` share.
- **Tweak panel:** click an element and step spacing, radius, colour or font through the theme scale, or edit text inline. Changes save straight into the branch file.
- **Taste page:** rules, with proposed rules awaiting confirmation, stale rules and contradictions.
- **Shared snapshot** (static, on the Worker): the same round view without the tweak panel, plus vote buttons and a comment field. No login.

## 6. Security

Full checklist in [engineering.md](engineering.md#security). In short:
- **Binding and headers:** the daemon binds 127.0.0.1 only. It checks the `Host` header (DNS rebinding), rejects any foreign `Origin` with 403, and sends no CORS headers.
- **Token:** every API request needs a per-launch bearer token. The UI receives it in the URL fragment and keeps it in sessionStorage. There are no cookies, so CSRF can't happen.
- **Prototypes:** served from a **second port** (separate origin) with `Content-Security-Policy: sandbox allow-scripts`, and framed with `sandbox="allow-scripts"`, never `allow-same-origin`. The UI accepts `postMessage` only from the iframe's own window and validates every message.
- **File serving:** only from `<project>/kostprobe/`, with realpath containment checks, an extension allowlist and `nosniff`.
- **Shares:** static prototype HTML/CSS only, never app data. Links are unguessable and expire.
- **Secrets:** deploy tokens go in the OS keychain; `~/.kostprobe` has mode 0700.
- **Trust model:** compiling Tailwind runs the project's own config code, the same as the project's build does. No telemetry.

## 7. Risks

| Risk | Mitigation |
|---|---|
| The Tailwind v4 Node API is internal and changes between minor versions | Version-check it, keep one adapter per major version, keep a test matrix (v3, v4.0, v4.1+) |
| NativeWind v5 (RC) moves the theme into CSS and pins versions tightly | Support the v4 preset first; v5 goes through the v4 path once it's stable |
| NativeWind-only theme helpers (`hairlineWidth()`, `platformSelect`) | Shim them to CSS equivalents; warn on unknown ones |
| Daemon lifecycle bugs (stale lockfile, version skew) | Health check plus pid check; restart once no round is open; `kostprobe doctor` |
| Agents write sloppy prototypes | `check` runs on every `twin_write`; the skill enforces 1–2 options and the "diverge first" rule |
| Cursor docs now redirect to "Grok Build" | Recheck the Cursor setup before publishing docs |

## 8. Sources

MCP TypeScript SDK releases (github.com/modelcontextprotocol/typescript-sdk), MCP Tasks extension and client matrix (modelcontextprotocol.io), MCP Apps spec (github.com/modelcontextprotocol/ext-apps), Claude Code MCP and plugin docs (code.claude.com), Codex MCP docs, timeout measurements (kinlab.ai, third party), Cursor forum reports, TasteLab and Agentation repos, Tailwind v4 blog and discussions, NativeWind v5 migration guide, Cloudflare Workers static-assets direct upload and limits, Vercel REST API and limits, isomorphic-git docs, Playwright docs.
