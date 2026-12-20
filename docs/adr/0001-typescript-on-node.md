# 0001. TypeScript on Node ≥22.12, distributed via npm

Status: accepted
Date: 2026-12-20

## Context and problem

Kostprobe must run wherever coding agents run. Every agent user has Node; Tailwind config and Playwright are JS; the MCP SDK v2 is the reference implementation. Node 20 has been EOL since Apr 2026.

## Considered options

- TypeScript on Node ≥22.12 via npm.
- Rust (has to call Node for Tailwind anyway).
- Node SEA (experimental).

## Decision outcome

TypeScript on Node ≥22.12, distributed via npm (`npx -y kostprobe mcp`). Bun binaries may follow later. Tooling is defined in [engineering.md](../engineering.md).

## Consequences

- Users need no extra runtime to start the MCP server.
- Code must use Node APIs only (no `Bun.*`); CI runs Node 22, 24 and 26.
- Bun binaries are a later, separate step.

Source: D1 in [architecture.md](../architecture.md).
