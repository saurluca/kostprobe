# Kostprobe — agent instructions

Kostprobe is a general-purpose, open-source MCP server and web UI. Coding agents show a human 1–2 clickable prototypes and learn the human's taste. It must work with any web or React Native project that uses Tailwind. Never build in anything specific to one project or company.

## Read first

| Task | Read |
|---|---|
| Any work | `docs/plan.md` (current phase and ticket), this file |
| Tools, files, HTTP, UI behaviour | `docs/spec.md`, which is the contract |
| Why things are built this way | `docs/architecture.md`, `docs/adr/` |
| Tooling, tests, CI, security rules | `docs/engineering.md` |
| Product intent | `docs/prd.md` |

## Commands

```
bun install --frozen-lockfile
bun run check            # fast gate (<30 s): biome, oxlint type-aware, tsc, knip, unit tests
bun run check:full       # everything CI runs: integration, fixtures, worker, ui, e2e, pack
bun run test:e2e         # Playwright only
bun run contracts:update # regenerate contracts/tools.json + schemas/ after a deliberate schema change
bun run dev              # daemon (watch) on fixtures/tw4-latest + UI dev server
```

Run `bun run check` before every commit, and `bun run check:full` before you call a ticket done.

## Layout

- `packages/kostprobe/src/shim`: stdio MCP shim. Tiny; it imports only `schema`, the SDK and Node built-ins.
- `packages/kostprobe/src/daemon`: HTTP server, rounds, twin, taste, renderer.
- `packages/kostprobe/src/tailwind`: one adapter per Tailwind setup.
- `packages/kostprobe/src/schema`: Zod schemas, the single source of truth for tools and files.
- `packages/kostprobe/src/migrations`: on-disk format migrations.
- `packages/ui`: Vite + Preact review UI.
- `packages/worker`: Cloudflare Worker for share links.
- `fixtures/`: test projects with pinned Tailwind versions.
- `contracts/`, `schemas/`: generated and committed. Never edit them by hand.
- `skills/kostprobe/SKILL.md`: the agent skill we ship.

## Invariants (never break these)

1. **The daemon holds no state that isn't on disk.** A crash must lose nothing.
2. **Every on-disk file has `schemaVersion`.** A format change needs a migration and a sample in `test/formats/vN/`.
3. **The spec is the contract.** If you change a tool, file or route, update `docs/spec.md` and `contracts/` in the same PR.
4. **Security checks are never bypassed**, not even in tests (engineering.md §6). Tests use a temp `KOSTPROBE_HOME` and port 0.
5. **stdout is reserved for MCP stdio.** Log to stderr.
6. **Tailwind is resolved from the user's project, never bundled.**
7. **`await_feedback` returns within 45 s.** No tool blocks longer.

## Never

- Publish to npm, create releases, or push to `main`.
- Add a runtime dependency without a one-sentence reason in the PR.
- Edit `CHANGELOG.md`, `dist/`, `contracts/`, `schemas/` or golden files by hand. Regenerate them, and say why in the PR.
- Lower coverage thresholds, skip tests or add `// @ts-ignore` / `biome-ignore` without a comment explaining why.
- Leave a `TODO` without an issue link.
- Add anything specific to one company, app or framework beyond the adapters listed in `docs/spec.md`.

## Workflow

- One ticket from `docs/plan.md` gives one branch (`feat/<ticket-id>-slug`), one PR, and one purpose, under ~400 changed lines.
- Write the failing test first (unit, contract, golden or E2E), then the code.
- PR title is a conventional commit: `feat(daemon): …`, `fix(ui): …`. PRs are squash-merged.
- If a decision in `docs/architecture.md` turns out wrong, write an ADR that supersedes it before changing course.
- When something is unclear, prefer the simplest reading of the spec and note the assumption in the PR. Ask the maintainer if the choice is hard to undo.

## Definition of done

- [ ] `bun run check:full` passes locally.
- [ ] A test fails without the change.
- [ ] Contract and golden diffs are reviewed and explained.
- [ ] `schemaVersion` and a migration are added if a format changed.
- [ ] `docs/spec.md` is updated if behaviour changed, and an ADR if a decision changed.
- [ ] The ticket's "done when" in `docs/plan.md` is met and ticked.
- [ ] Conventional PR title, no new dependency without a reason, no untracked TODOs.
