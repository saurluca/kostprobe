# Kostprobe — build plan (v0)

Status: proposal, 20 Dec 2026. Architecture: [architecture.md](architecture.md). Each phase ends with something usable, and you dogfood it in a real app before the next phase starts.

## Phase 0 — Click prototype of Kostprobe itself (1–2 days)

Goal: feel the review flow before building it.

- Static HTML click prototype covering the inbox, a round view (current version vs 2 branches, recommended pick, reason chips), the tweak panel, the taste page, and the shared vote page on a phone.
- Built in the format of decision D6 (one HTML file per screen plus Alpine), so it also tests that format.
- **Done when:** you have clicked through it and settled the open UX questions (keyboard set, reason chips, where tweaks live).

## Phase 1 — Walking skeleton (about 1 week)

Goal: a real round from Claude Code, end to end, on localhost.

- Repo setup:
  - pnpm workspace with `packages/server` (shim plus daemon) and `packages/ui` (Vite + Preact).
  - TypeScript strict, Vitest, Biome, GitHub Actions running on Node 20 and 22.
- Shim → daemon: lockfile, detached spawn, health check, token, 127.0.0.1 only (D4).
- Tools: `start_round`, `await_feedback` (45 s cap plus progress), `twin_read`, `twin_write`.
- Prototype serving:
  - screens and branch files from `kostprobe/`,
  - vendored Alpine,
  - `<kp-block>` expansion,
  - Tailwind v4 compile from the project's own install (D8).
- UI: inbox and round view, pick plus a one-line reason, results saved to `feedback.jsonl`.
- `npx kostprobe init`: writes `config.json`, finds the Tailwind entry and fonts, writes `SKILL.md` and the AGENTS.md pointer.
- **Done when:** in a test project, Claude Code opens a round with 2 screens styled in the project's tokens, you pick one in the browser, and the agent receives the winner and the reason. Two parallel sessions share one tab.

## Phase 2 — The twin and the taste ledger (about 1 week)

Goal: rounds build on each other and taste is remembered. This is the core value.

- Versions: `versions.jsonl`, `.objects/`, `merge_round`, rollback, and the base-hash check (D10).
- Ledger:
  - `propose_rules`,
  - a confirm/reject step after each round,
  - `rules.json` plus `taste.md`,
  - `get_taste`,
  - strength decay and stale marking.
- Skill v1: read the ledger first; ask only for new or broad work; 1–2 options with one recommended; diverge first, then refine.
- Bootstrap modes: `grow` (default), `code` (the agent rebuilds screens from the source code), `screenshots` (the agent recreates them from images).
- Tailwind v3 path plus the NativeWind v4 preset, so it works on Expo projects.
- **Done when:** a week of real use on one app, with at least 10 rounds, at least 8 confirmed rules, and the agent visibly avoiding a rejected pattern without being told.

## Phase 3 — Tweaks and checks (about 1 week)

Goal: fewer words needed, exact values come back.

- Tweak panel:
  - parse5 source offsets, `data-kp-src` injection, click to select,
  - stepping spacing, radius, colour and font through the theme scale,
  - inline text edits,
  - saving as class diffs with tailwind-merge and magic-string (D9).
- `check`: off-token values, contrast (axe-core), overflow, console errors, near-duplicate variants.
- `screenshot`: playwright-core with the system Chrome and a lazy install of the headless shell (D12). The verify step compares a twin screen with the real app at a URL.
- **Done when:** you can fix spacing or wording in a round without typing, and the diff the agent receives touches only class or text tokens.

## Phase 4 — Share and vote (about 1 week)

Goal: co-founders vote by link from their phones.

- `kostprobe connect cloudflare`: stores the token in the keychain and creates the Worker and the D1 database once.
- `share_round`:
  - static snapshot with precompiled CSS,
  - upload under `/s/<token>/`,
  - expiry manifest and pruning of expired shares,
  - vote and comment endpoint stored in D1.
- Votes show up in the round view, attributed by the name each reviewer types. You still decide.
- The tool works fully without this.
- **Done when:** a co-founder opens the link on their phone, taps through both options and votes, and you see it within a minute.

## Phase 5 — Open-source release (about 1 week)

- README with a 60-second demo GIF, docs site (or just `docs/`), and examples covering plain web plus Tailwind v4 and Expo plus NativeWind.
- Claude Code plugin plus marketplace file, and setup snippets for Codex and Cursor (recheck the Cursor docs first).
- `kostprobe doctor`, error messages, Windows/macOS/Linux CI.
- Release via npm with provenance and a changelog.
- **Done when:** a stranger can go from zero to their first round in under 5 minutes by following the README.

## Later (not v1)

- MCP Apps round card
- MCP Tasks for Claude Code
- Bun single binaries
- Vercel adapter
- a real-app adapter (Expo web variant route)
- mechanical HTML→RN conversion
- a predicted verdict per option
- Figma import

## Open questions

1. Phase 0 first, or start Phase 1 straight away?
2. pnpm workspace or a single package? A single package is simpler, but the UI build has to live in it.
3. Should `.objects/` and `rounds/` be committed by default or gitignored? The default here is commit.
4. Should the first dogfood project be the Prevery app (Expo + NativeWind v4) or a plain web project?
