# Kostprobe — build plan

Status: Phases 1–2, P3-4, P4-1..3 and P5-4 done (P4 gate needs a real Cloudflare run); `kostprobe` 0.1.x is on npm (21 Dec 2026). Contract: [spec.md](spec.md). Why: [architecture.md](architecture.md). How: [engineering.md](engineering.md). Rules for agents: [../AGENTS.md](../AGENTS.md).

Each ticket is one PR, under ~400 changed lines. It starts with a failing test and ends when its **Done when** holds and `bun run check:full` passes. Tick the box in this file in the same PR. Each phase ends with a **gate**: the maintainer uses the result on a real project before the next phase starts.

## Decisions taken (were open questions)

| Question | Decision |
|---|---|
| Phase 0 first? | Phase 0 (click prototype of the review UI) runs **in parallel** with Phase 1. Phase 1 builds a plain, functional UI; Phase 0's outcome restyles it in Phase 3. |
| Workspace or single package? | Bun workspace that publishes one package (engineering.md §1). |
| Commit `.objects/` and `rounds/`? | Committed by default; `kostprobe init --lean` gitignores them. |
| First real project? | Any Tailwind project the maintainer uses daily. CI covers `plain-web`, `tw3`, `tw4.0`, `tw4-latest` and `nativewind4`. Nothing project-specific lands in the code. |
| Real-app adapter in v1? | No. v1 verifies against the real app with `screenshot({url})`; an adapter is "Later". |
| In-chat (MCP Apps) or browser tab? | Browser tab in v1. |

## Versions (verified)

Verified 20 Dec 2026 against npm (MCP server 2.6.0, TypeScript 7.1.2, Vitest 5.1.2, Bun 1.4.5). TypeScript runs as `tsc -p` with `noEmit`. Still to re-check when P1-8 lands: Cursor CLI's MCP tool timeout (assumed ~60 s; `await_feedback` returns within 45 s).

## Phase 0 — Click prototype of the review UI (needs the human, 1–2 days)

- [ ] **P0-1** Write static prototypes in the twin format (spec §2.2) for: inbox, round view (current plus 2 items), tweak panel, taste page, shared vote page (phone). Put them in `docs/prototype/`.
  **Done when:** the maintainer has clicked through them and written answers to these in `docs/prototype/NOTES.md`: final reason chips, keyboard set, tweak panel placement, and what the taste page shows first.

## Phase 1 — Walking skeleton (about 1 week)

The loop in its simplest form, end to end.

- [x] **P1-1 Repo scaffold.**
  - Contents: workspace, tsconfig, Biome, oxlint, knip, Vitest projects, Playwright config, lefthook, `bun run check` and `check:full`.
  - CI workflow: matrix, SHA-pinned actions, actionlint, zizmor, PR-title check.
  - Repo settings files: Renovate config, issue forms, release-please config (no publish yet).
  - ADRs 0001–0013 from architecture D1–D13.
  - **Done when:** CI is green on an empty `cli.ts` that prints its version, and `bun run check` takes under 30 s.
- [x] **P1-2 Schemas and contracts.**
  - All Zod schemas from spec §2–§5 in `src/schema/`.
  - `z.toJSONSchema()` output written to `schemas/`.
  - Migration framework with a v1 sample per format.
  - **Done when:** unit tests parse every sample, reject invalid ones with `E_SCHEMA` and a field hint, and `schemas/*.json` are generated and committed.
- [x] **P1-3 Safe file layer.**
  - Path containment (realpath), atomic writes, JSONL append, `KOSTPROBE_HOME`.
  - **Done when:** tests cover traversal, symlink escape, NUL bytes, absolute paths and concurrent appends.
- [x] **P1-4 Daemon and shim lifecycle.**
  - Lockfile, `O_EXCL` spawn lock, health check, token, Host and Origin checks, version-mismatch restart.
  - `/rpc`, `/health`, `/events`.
  - **Done when:** the integration tests in engineering.md §4 pass (two shims racing leave one daemon; after `kill -9` the next start takes over; 401 and 403 cases), on Linux, macOS and Windows.
- [x] **P1-5 Tailwind v4 adapter.**
  - Detect the project's Tailwind, extract class candidates with the project's `@tailwindcss/oxide` `Scanner`, then compile with `@tailwindcss/node` `build()`; cache one compiler per theme hash, incremental `build`.
  - **Done when:** golden CSS matches for `tw4.0`, `tw4-latest` and `plain-web`, and an unsupported version gives `E_TAILWIND` with a hint.
- [x] **P1-6 Renderer.**
  - Expand `<kp-block>`, rewrite `kp:screen/` links, inject head assets (CSS, Alpine). Fonts come with P2-5, the overlay script with P3-1.
  - Prototype port with the CSP sandbox header (`sandbox allow-scripts; connect-src 'none'`) and `viewKey`. Context `current` only; `v<N>` comes with P2-1 and round branches with P1-8.
  - Reject `<script>` and `on*=` (hygiene; the CSP sandbox is the boundary).
  - Block nesting max depth 8 with cycle detection (`E_SCHEMA`).
  - **Done when:** golden HTML tests pass, and `E_SCRIPT` and `broken-link` cases are covered.
- [x] **P1-7 Twin tools.** `twin_read`, `twin_write` (validate, static check rules, write `html` or `base64` files, create a version), project-root resolution, one write lock per project.
  - **Done when:** MCP in-memory tests cover writing two screens, reading them back, `E_PATH` (including `versions.jsonl` and `.objects/`), a missing `kostprobe/config.json` (`E_NOT_FOUND`), and a version line being written.
- [x] **P1-8 Round tools.**
  - `start_round` (runs `check`, rejects with `E_CHECK`), `await_feedback` (≤45 s, partial results, progress notifications), `cancel_round`, `get_round`, `list_rounds`.
  - `feedback.jsonl` events from spec §2.5; HTTP routes `/api/rounds…` from spec §4.
  - **Done when:** in-memory tests cover the pending → complete flow, a 45 s cap returning `pending`, a round cancelled via `cancel_round` and via a `cancel` event (status `cancelled`), `E_CHECK` on an option with an error, and output that matches `outputSchema`. `contracts/tools.json` is committed.
- [x] **P1-9 Review UI v0.**
  - Inbox, round view (`/r/<projectId>/<roundId>`) with current plus items in phone frames, pick, reason chips plus a note, direction, submit, cancel, keyboard keys.
  - Token taken from the URL fragment; `/events` read with `fetch()` streaming.
  - **Done when:** the Playwright E2E below passes.
- [x] **P1-10 `init` and skill.** (The smoke test lists all tools over stdio from `dist/cli.js`, in `test/integration/cli.test.ts`.)
  - `kostprobe init` detects Tailwind and fonts and writes `config.json`, the skill (`.agents/skills/`, and `.claude/skills/` unless the Claude Code plugin is installed), the AGENTS.md section (after showing a diff and asking), and MCP config snippets for Claude Code, Codex and Cursor.
  - `kostprobe open` and `doctor` (basic).
  - **Done when:** an integration test runs `init` on each fixture and checks the written files, and the Inspector smoke test lists all tools.

**Phase 1 E2E** (`e2e/phase1.spec.ts`):
1. A scripted MCP client runs `init` on `tw4-latest` and writes 2 screens via `twin_write`.
2. It calls `start_round` with items a and b, with a recommended.
3. The browser opens the URL and shows 3 columns styled in the fixture's theme. It picks b, adds a chip and a note, and submits.
4. `await_feedback` returns `complete` with winner b and the reasons.

**Gate:** the maintainer runs one real round from Claude Code on their own project.

## Phase 2 — Twin history and taste ledger (about 1 week)

The core value.

- [x] **P2-1 Versions.**
  - `versions.jsonl`, `.objects/`, detecting manual edits, rollback (`twin_read({version})` then `twin_write({files, replace: true})`).
  - **Done when:** unit tests cover creating, reading and rolling back versions and the manual-edit version.
- [x] **P2-2 `merge_round`.**
  - Branch copies per item, base-hash check, `E_BASE_CHANGED`; copies the winner's branch files (tweaks were already applied on submit) into `twin/`.
  - **Done when:** tests cover a clean merge, a conflict listing the paths, a merge creating a version with `roundId`, and a `current` winner setting status `merged` without a new version.
- [x] **P2-3 Taste ledger.**
  - `rules.json`, strength, decay, stale and conflicts derived on read, `taste.md` rendering.
  - `get_taste`, `propose_rules` (new rules and evidence via `ruleId`), `PATCH /api/projects/<projectId>/rules/<id>`.
  - **Done when:** unit tests use fake time for decay and staleness, a conflict appears for "against" evidence on a strong rule, and `taste.md` matches its golden file.
- [x] **P2-4 Taste UI.** Proposed rules after submit (accept, edit or reject), and the `/taste` page.
  - **Done when:** the E2E below passes.
- [x] **P2-5 Tailwind v3 and NativeWind v4 adapters.**
  - PostCSS path, NativeWind preset, shims for RN-only helpers (warn on unknown ones), `@font-face` generated from `config.fonts`.
  - **Done when:** golden CSS matches for `tw3` and `nativewind4`.
- [x] **P2-6 Skill v1 and bootstrap modes.**
  - Finalise `skills/kostprobe/SKILL.md`.
  - MCP `instructions` (key rules in the first 512 characters, ≤4,096 total).
  - Bootstrap guidance for `grow`, `code` and `screenshots`.
  - **Done when:** a test asserts the instruction length limits, and the skill is copied by `init`.

**Phase 2 E2E:**
1. Round 1 is picked with the note "too busy".
2. The client calls `propose_rules`, and the human accepts the rule in the UI.
3. `get_taste` returns the rule.
4. `merge_round` creates v2.
5. Round 2 is based on v2, and after rolling back v1 reads correctly.

**Gate:** one week of real use with at least 10 rounds and at least 8 accepted rules. The agent visibly follows a rule without being reminded. Record the findings in `docs/dogfood.md`.

## Phase 3 — Tweaks, checks, screenshots (about 1 week)

- [ ] **P3-1 Source mapping.**
  - parse5 offsets injected as `data-kp-src` at serve time only, plus the overlay script that selects an element and sends it via `postMessage` (validated, source-checked).
  - **Done when:** golden tests cover the injection and a test proves files on disk stay unchanged.
- [ ] **P3-2 Tweak panel.**
  - Grouped classes, stepping through the theme scale, inline text edits, live incremental CSS.
  - Tweaks recorded as events; on submit the winner's tweaks are written into its branch files as class diffs (tailwind-merge plus magic-string), others discarded.
  - **Done when:** an E2E changes `p-4` to `p-6` and edits a word, and the branch file diff shows exactly those tokens.
- [ ] **P3-3 `check`.** Every rule in spec §3, axe-core contrast through playwright-core, and the near-duplicate heuristic.
  - **Done when:** each rule has a fixture that triggers it and one that passes.
- [x] **P3-4 `screenshot`.** playwright-core with the system Chrome or the headless shell (installed only by `doctor`), `E_BROWSER` if neither, viewport from config.
  - **Done when:** an integration test screenshots a twin screen and a `127.0.0.1` URL, a missing browser gives `E_BROWSER`, and `doctor` reports whether Chrome was found.
- [ ] **P3-5 UI restyle** based on `docs/prototype/NOTES.md` from Phase 0. Visual snapshots on Linux.
  - **Done when:** the visual snapshots are committed and the E2Es still pass.

**Gate:** in real use, the maintainer fixes spacing or wording in a round without typing feedback.

## Phase 4 — Share and vote (about 1 week)

- [x] **P4-1 Worker.**
  - Vote page under `/s/<token>/`, prototypes on a separate origin with the CSP sandbox, `POST /vote`, `GET /api/votes` with the owner secret, share metadata and expiry in D1 (410), rate limits, D1 migrations.
  - **Done when:** `@cloudflare/vitest-plugin` tests cover serving, voting, expiry and the rate limit.
- [x] **P4-2 `kostprobe connect cloudflare`.**
  - Token stored in the keychain (with a file fallback), and the Worker and D1 database provisioned once.
  - **Done when:** tests with a mocked Cloudflare API (MSW) cover first-time setup, re-running it (idempotent), and a bad token.
- [x] **P4-3 `share_round`.**
  - Static snapshot with precompiled CSS, upload with hash dedupe; each upload re-includes all live shares and drops expired ones.
  - While a shared round is open the daemon polls `/api/votes` every 30 s and appends `vote` events (deduped by `voteId`); they appear in the UI and in `await_feedback` as `guestVotes`.
  - **Done when:** an E2E against a local Miniflare runs share → vote as a guest → the vote appears in the owner UI.
- [ ] **P4-4 Vercel adapter** (optional, can move to Later).
- [x] **P4-5 Tunnel mode (remote sessions).** When the agent runs in a cloud container, the owner can't reach `127.0.0.1` there. Tunnel mode puts the owner UI and the proto port behind two Cloudflare quick tunnels, so the round link works from the owner's own browser. Owner picks, tweaks and merges then work as they do locally.
  - **Gate 0 (feasibility, the maintainer runs it in a cloud session):** `cloudflared tunnel --url http://127.0.0.1:9` prints a `https://*.trycloudflare.com` URL, and that URL opens from a laptop. If egress is blocked, stop here and fall back to the owner link below.
  - **Opt-in:** `KOSTPROBE_TUNNEL=1`, set in the MCP config `env`. It is off by default, so local use never changes.
  - **Binary:** use `cloudflared` from PATH, otherwise download a pinned release into `<KOSTPROBE_HOME>/bin/` and check its SHA-256 (Linux and macOS, x64 and arm64). `doctor` reports it. Error `E_TUNNEL` with a hint.
  - **Start:** the daemon spawns `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>` for each port. It parses the URL from stderr, gives up after 20 s, and kills both children on shutdown and idle exit.
  - **Lockfile:** add `publicUrl` and `publicProtoUrl` to `daemon.json` (schema update, then `bun run contracts:update`). The shim keeps talking to `127.0.0.1`.
  - **URLs:** one helper `baseUrl()` / `protoBase()` replaces the hard-coded `http://127.0.0.1:${port}` in `rounds.ts:266`, the `serveUi` proto origin (CSP `frame-src`) in `server.ts:195`, and the proto URL in `server.ts:294`.
  - **Guards:** the Host check in `server.ts:142` and `proto.ts:74` accepts exactly `127.0.0.1:<port>` or the tunnel host. The Origin check accepts exactly the matching origin. Never a wildcard and never CORS headers. The bearer token stays in the `#t=` fragment, so Cloudflare never sees it.
  - **SSE:** Cloudflare documents that quick tunnels don't support SSE. If `EventSource` fails, the UI falls back to polling round state every 2 s; in tunnel mode it polls from the start.
  - **Screenshot:** still renders through `127.0.0.1` (the `LOCAL_HOSTS` check in `screenshot.ts` stays).
  - **Security note** in `docs/engineering.md` §6: the UI shell and the proto pages are now reachable from the internet. The API still needs the token. Proto URLs carry the 22-character view key and keep the sandbox (no `allow-same-origin`). Add a per-IP rate limit on 401s.
  - **Tests:** unit tests use a fake `cloudflared` script that prints a URL, hangs, or exits. Integration: the Host and Origin guards with a tunnel host set. E2E: a small local reverse proxy plays the tunnel (it rewrites Host and drops SSE), and the test runs a pick → `await_feedback` → merge through it.
  - **Docs:** SKILL and README get "Remote sessions (Claude Code cloud)": set `KOSTPROBE_TUNNEL=1`, then open the link that `start_round` returns.
  - **Fallback (separate ticket if Gate 0 fails):** an owner link through the Worker, where the share token plus an owner key lets the owner pick and leave notes, and the daemon applies them on its next poll.
  - Done 22 Dec 2026: `src/daemon/tunnel.ts`, opt-in in `main.ts`, guards in `server.ts`/`proto.ts`, UI polling. Deviations from the plan: no lockfile change (the daemon keeps the URLs in memory, so contracts are unchanged). It waits 15 s after registration and then probes the URL, a fix for the NXDOMAIN caching found in live testing. Tests: `test/integration/tunnel.test.ts` (fake cloudflared and guards). Live check: `KOSTPROBE_TUNNEL=1 bunx playwright test --timeout 180000 e2e/phase1.spec.ts` passed through real tunnels. The remaining step is to run it from a real cloud session.
  - **Done when:** in a real Claude Code cloud session, `start_round` returns a `trycloudflare.com` link. The owner picks from a laptop browser, `await_feedback` returns the pick, and `merge_round` merges it. `check:full` and the E2E are green.

**Gate:** a second person votes from their phone on a real share link.

## Phase 5 — Open-source release (about 1 week)

- [ ] **P5-1 README.** Pitch, demo GIF, a 60-second quickstart, how it works, what it is not, the security model, the Scorecard badge.
- [ ] **P5-2 Claude Code plugin** (`.claude-plugin/marketplace.json` plus the plugin directory with the skill and `.mcp.json`) and setup docs for Codex and Cursor. Recheck the Cursor docs first; they now redirect to "Grok Build".
- [ ] **P5-3 `doctor` complete,** with error-message review (every `hint` actionable).
- [x] **P5-4 Release pipeline.** release-please, publishing via trusted publishing, provenance. The maintainer does the first publish by hand.
  - Done 21 Dec 2026: 0.1.1 published by hand; from 0.1.2 CI **stages** each release (`npm stage publish`, provenance) and the maintainer approves it with 2FA. See [RELEASING.md](../RELEASING.md).
- [ ] **P5-5 Examples:** `examples/plain-web` and `examples/react-native-nativewind`.

**Gate:** someone new goes from zero to their first round in under 5 minutes, using only the README.

## Later

- MCP Apps round card
- MCP Tasks for Claude Code
- Bun single binaries
- a real-app adapter (dev-server variant route)
- mechanical HTML→React/RN conversion
- a predicted verdict per option
- Figma import
- NativeWind v5 once it's stable
