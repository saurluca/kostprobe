# Kostprobe — engineering standards

How we build Kostprobe. Most of it is built by coding agents, so every rule here is meant to be checked by a machine. Researched Dec 2026. Versions are the minimums to start with; Renovate keeps them current.

## 1. Repo layout

A Bun workspace (package manager and script runner; the published package runs on Node) that publishes **exactly one** npm package.

```
packages/kostprobe/        published: CLI, MCP shim, daemon. dist/ui is copied in at build time
  src/cli.ts               entry; subcommands mcp | daemon | init | open | connect | doctor | migrate
  src/shim/                stdio MCP server, forwards to the daemon. Must stay tiny (see boundaries)
  src/daemon/              HTTP server, rounds, twin store, taste ledger, renderer
  src/tailwind/            adapters: v3 (PostCSS), v4 (@tailwindcss/oxide Scanner + @tailwindcss/node), nativewind-v4 preset
  src/schema/              Zod schemas for tools and files: the single source of truth
  src/migrations/          on-disk format migrations vN → vN+1
packages/ui/               private: Vite + Preact review UI
packages/worker/           private: Cloudflare Worker for share links (wrangler)
fixtures/                  private test projects with exact pins: tw3, tw4.0, tw4-latest, nativewind4, plain-web
bunfig.toml                `peer = false`: unmet peers (nativewind's React Native) are not auto-installed
contracts/tools.json       committed snapshot of tools/list (names plus input and output JSON Schemas)
packages/kostprobe/schemas/*.schema.json  generated from Zod (golden test, `bun run contracts:update`), published, referenced via $schema
skills/kostprobe/SKILL.md  agent skill (copied to dist/skills/ at build time for the npm package; also in the Claude Code plugin)
docs/                      prd, architecture, spec, plan, engineering; docs/adr/ for decisions
```

**Boundaries.** Biome `noRestrictedImports` overrides enforce these:
- `src/shim/**` may import only `src/schema/**`, the MCP SDK and Node built-ins. That keeps it fast to start.
- `packages/ui` never imports from `packages/kostprobe/src/daemon/**`. It shares types through `src/schema/**` only.

## 2. Toolchain

| Concern | Pick | Notes |
|---|---|---|
| Runtime | Node ≥ 22.12 (`engines`) | CI runs Node 22, 24 and 26. Use Node APIs only; no `Bun.*`. |
| Package manager | Bun 1.4 (`packageManager` field, workspaces), committed `bun.lock`, `--frozen-lockfile` in CI | Bun only installs and runs scripts; tools and tests run on Node. Dependency lifecycle scripts run only for `trustedDependencies` |
| Language | TypeScript 7 (`tsc` for type checks only, `noEmit`) | strict flags below |
| Bundler | tsdown (ESM, `platform: node`, `target: node22`, no `.d.ts`) | lazy `import()` the daemon from the `mcp` subcommand |
| UI | Vite + Preact | built into `packages/ui/dist`, copied to `dist/ui` |
| Format and lint | Biome 2 | plus oxlint `--type-aware` for the promise and type rules |
| Dead code | knip | in `bun run check` |
| Tests | Vitest 5 (`test.projects`), Playwright for E2E | details in §4 |
| Schemas | Zod 4 | already a dependency of MCP SDK v2; `z.toJSONSchema()` generates `schemas/` |
| MCP | `@modelcontextprotocol/server` v2 (spec 2026-07-28) | stdio transport |
| Release | release-please + npm trusted publishing (OIDC) | §5 |
| Dependency updates | Renovate | §5 |

`tsconfig.base.json`:
```json
{ "compilerOptions": {
  "strict": true, "noUncheckedIndexedAccess": true, "exactOptionalPropertyTypes": true,
  "verbatimModuleSyntax": true, "erasableSyntaxOnly": true, "isolatedModules": true,
  "noImplicitOverride": true, "noFallthroughCasesInSwitch": true,
  "module": "preserve", "moduleResolution": "bundler", "noEmit": true,
  "types": ["node"], "skipLibCheck": true } }
```

`.oxlintrc.json`:
```json
{ "categories": { "correctness": "off" }, "rules": {
  "typescript/no-floating-promises": "error", "typescript/no-misused-promises": "error",
  "typescript/await-thenable": "error", "typescript/switch-exhaustiveness-check": "error",
  "typescript/no-unnecessary-condition": "warn" } }
```

**Runtime dependencies are on a short list:**
- `@modelcontextprotocol/server`
- `zod`
- `parse5`
- `magic-string`
- `tailwind-merge`
- `playwright-core`
- `@napi-rs/keyring`
- `alpinejs` (its `dist/cdn.min.js` is served to prototypes as-is)

Any addition needs a sentence in the PR explaining why the standard library or an existing dependency isn't enough. Tailwind is **never** bundled; it's resolved from the user's project.

## 3. Commands

Every command runs non-interactively and exits non-zero on failure.

| Command | What | Target time |
|---|---|---|
| `bun run check` | `biome check` → `oxlint --type-aware` → `tsc -p tsconfig.json` → `knip` → `vitest run --project unit` | < 30 s |
| `bun run check:full` | `check` plus the `integration`, `fixtures`, `worker` and `ui` projects, `bun pack` checks (`publint`, `dist/ui/index.html` present), contract check | CI (plus `bun run test:e2e` after a build, on Node 24 only) |
| `bun run test:e2e` | Playwright only | |
| `bun run contracts:update` | regenerate `contracts/tools.json` and `schemas/` | |
| `bun run dev` | daemon in watch mode against `fixtures/tw4-latest`, plus the UI dev server | |

Pre-commit (lefthook) runs only `biome check --write --staged`. CI enforces the rest.

## 4. Testing

**Rule:** every change comes with a test that fails without it. Write the test first for anything with a contract (tool, file format, HTTP route).

| Layer | How | What it protects |
|---|---|---|
| Unit | Vitest `unit` project (node) | pure logic: path checks, rule decay, merge and base-hash logic, block expansion, class-diff writer |
| MCP in-process | `InMemoryTransport.createLinkedPair()` plus `Client` from `@modelcontextprotocol/client`; import both halves from the same module | every tool: happy path, each error code in spec §5, output validates against `outputSchema` |
| Contract | snapshot `tools/list` to `contracts/tools.json`; CI fails on any diff not committed | accidental API changes |
| Golden files | `toMatchFileSnapshot('__golden__/<fixture>/…')` after normalising version banners | compiled CSS per fixture, expanded `<kp-block>` HTML, `data-kp-src` injection, `taste.md` rendering |
| Formats | one sample file per past `schemaVersion` in `test/formats/vN/`; each must migrate and parse | users' committed files keep working |
| Fixtures matrix | `describe.each(['tw3','tw4.0','tw4-latest','nativewind4','plain-web'])` | Tailwind detection and theming across setups |
| Integration | real `dist/cli.js` processes with a temp `KOSTPROBE_HOME` and port 0 | daemon lifecycle: two shims racing leave one daemon; `kill -9` leaves a stale lock and the next start takes over; version-mismatch restart; 401 on a bad token; 403 on a bad Host or Origin; path traversal and symlink escape blocked. Runs on Windows too (file-mode checks skipped there). |
| Smoke | `npx --yes @modelcontextprotocol/inspector@<pinned> --cli node dist/cli.js mcp --method tools/list` | the built package starts and lists tools |
| E2E | Playwright `webServer` starts the daemon on a fixture. A scripted MCP client opens a round, the browser picks, submits and tweaks, and the client receives the result | the whole loop of each phase (see plan.md) |
| Visual | `toHaveScreenshot` on Linux only | review UI regressions |
| Worker | `@cloudflare/vitest-plugin` with D1 migrations; MSW for outbound requests | share routes, expiry (410), vote limits |

Coverage uses `@vitest/coverage-v8` at the same exact version as Vitest. Thresholds start at 80 % lines on `packages/kostprobe/src`; never lower them.

Golden or contract updates (`-u`, `contracts:update`) need a line in the PR explaining why the output changed.

## 5. CI and release

- **GitHub Actions:**
  - `permissions: {}` at the top of each workflow; grant per job.
  - Pin every action by full SHA with a `# vX.Y.Z` comment.
  - Lint workflows with `actionlint` and `zizmor`.
- **Matrix** (`fail-fast: false`):
  - ubuntu × Node 22/24/26 runs `check:full`.
  - macOS × 24 and Windows × 24 run `check` plus integration.
  - E2E, fixtures and Worker tests run on ubuntu only.
- **PRs:**
  - Squash-merge only.
  - The PR title must be a conventional commit (`feat(daemon): …`), checked by `amannn/action-semantic-pull-request`.
- **Release:**
  - release-please opens the release PR and writes `CHANGELOG.md`. Never edit the changelog by hand.
  - A separate publish job runs on Node 24 with `id-token: write` and uses npm trusted publishing; provenance is automatic.
  - The very first publish is done by hand by a maintainer. After that, configure the trusted publisher on npmjs.com and enable direct publish.
- **Renovate:** `config:recommended`, `helpers:pinGitHubActionDigests`, `minimumReleaseAge: "3 days"`, lockfile maintenance. Fixtures `tw3`, `tw4.0` and `nativewind4` are pinned and excluded; only `tw4-latest` follows releases.
- **Supply chain:**
  - `bun audit --prod --audit-level=high` blocks CI.
  - The OpenSSF Scorecard action runs, with a badge in the README.
  - GitHub private vulnerability reporting is on.

## 6. Security

Every item has a test in the integration suite.

1. **Binding:** bind `127.0.0.1` only, never `0.0.0.0`.
2. **Host:** the header must be `127.0.0.1:<port>`, otherwise 403. All URLs use `127.0.0.1`, never `localhost` (it may resolve to `::1`). This protects against DNS rebinding; local MCP servers had public advisories for missing exactly this in Nov 2026.
3. **Origin:** if present, it must equal the daemon's own origin, otherwise 403.
4. **Token:** a per-launch bearer token is required on `/api/*`, `/rpc` and `/events`; the static UI routes (`/`, `/r/*`, `/taste`, `/assets/*`) need none. The UI reads `/events` with `fetch()` streaming, not `EventSource`, so it can send the header. The UI gets the token in the URL fragment and keeps it in sessionStorage. No cookies (so no CSRF) and no CORS headers.
5. **Prototype port:** prototypes are served on a separate port with `Content-Security-Policy: sandbox allow-scripts; connect-src 'none'` and `X-Content-Type-Options: nosniff`, and framed with `sandbox="allow-scripts"`. Never use `allow-same-origin`. This sandbox plus the separate origin is the security boundary.
6. **postMessage:** the UI accepts messages only when `event.source === iframe.contentWindow` and parses each one with Zod.
7. **Paths:**
   - Decode once and reject NUL bytes.
   - `realpath` the target and the root, and require `path.relative(root, target)` to be neither absolute nor starting with `..`.
   - Allow only the extensions `.html .css .js .woff2 .woff .ttf .otf .png .jpg .jpeg .webp .svg`.
   - The root is `<project>/kostprobe/` only. Twin paths must start with `screens/`, `blocks/` or `assets/` (`E_PATH`).
8. **Agent-written HTML:** `<script>` and inline `on*=` handlers are rejected (`E_SCRIPT`). Alpine directives are the only behaviour allowed. This is hygiene, not a security boundary: Alpine directives such as `x-init` run JS. The boundary is item 5.
9. **Files:** `~/.kostprobe` is 0700 and `daemon.json` 0600, enforced and tested on POSIX only (skipped on Windows). Deploy tokens go in the OS keychain, falling back to a 0600 file with a warning on headless Linux.
10. **Shares:** static files only. 128-bit random tokens; share metadata and expiry live in D1 (no static manifest, which would leak tokens); expired shares return 410. Prototypes are served with the same CSP sandbox on a separate origin from the vote API, so prototype JS can't forge votes. Votes are rate-limited and rendered escaped.
11. **Tunnel mode** (`KOSTPROBE_TUNNEL=1`, opt-in): the daemon still binds `127.0.0.1`; cloudflared forwards the two Cloudflare quick tunnels to it. Host must then be `127.0.0.1:<port>` or exactly that port's tunnel host, and Origin must match the host it came with. The UI shell and prototypes become reachable from the internet; the API still needs the token, which stays in the fragment (never sent, so Cloudflare never sees it), and prototype URLs still carry the view key and the sandbox. Our own headless browser (`screenshot`) keeps using `127.0.0.1`. A downloaded cloudflared is pinned and SHA-256-checked.
12. **Trust model:** documented in the README. Compiling Tailwind executes the project's own config, as its own build does.

## 7. Code style

- Small modules with deep interfaces. Pure functions for the logic (merge, decay, diffs); side effects at the edges (fs, http, spawn).
- Validate input with Zod at every trust boundary: MCP input, HTTP bodies, files read from disk, and postMessage.
- Errors are typed, `{ code, message, hint }` (spec §5). Never throw strings. Every `hint` tells the user what to do next.
- Files are written atomically (temp file plus rename). JSONL is append-only.
- No `any`; `unknown` plus a parse instead. No non-null `!` without a comment.
- Log to stderr only. stdout belongs to the MCP stdio protocol. `KOSTPROBE_DEBUG=1` enables verbose logs.
- Comments explain *why*. No commented-out code. No `TODO` without an issue link.

## 8. Decisions

- Architectural decisions live in `docs/adr/NNNN-title.md` (MADR format).
- D1–D13 in architecture.md are the initial set. Phase 1 turns them into ADRs 0001–0013.
- Changing one needs a new ADR that supersedes the old one, never an edit in place.
