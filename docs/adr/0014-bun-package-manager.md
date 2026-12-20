# 0014. Bun as package manager and script runner

Status: accepted
Date: 2026-12-20

## Context and problem

The first scaffold used pnpm. The maintainer works with Bun day to day and asked to use it here too.

## Considered options

- pnpm workspace (as in engineering.md before this ADR)
- Bun workspace for installs and scripts, Node as the runtime of the published package

## Decision outcome

Bun installs dependencies (`bun.lock`, workspaces in `package.json`) and runs scripts (`bun run check`). Everything the package ships still targets Node ≥ 22.12 (D1): Vitest, tsc, tsdown and the CLI run on Node, and no `Bun.*` API is used in `packages/kostprobe/src`.

## Consequences

- CI installs Bun with `oven-sh/setup-bun` and keeps the Node 22/24/26 matrix.
- Lifecycle scripts run only for `trustedDependencies` (today: `lefthook`).
- `bun audit` replaces `pnpm audit`; `bun pack` is used by publint.
- Bun single binaries remain a "Later" item in plan.md.
