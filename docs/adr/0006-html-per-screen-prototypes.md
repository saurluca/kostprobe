# 0006. One HTML file per screen with Tailwind and Alpine.js

Status: accepted
Date: 2026-12-20

## Context and problem

Prototypes must be easy for LLMs to write, need no build step, and let an agent branch only the affected screen.

## Considered options

- One HTML file per screen with Tailwind classes, `<a href>` between screens, vendored Alpine.js for local state.
- Hash-route SPA.
- A JSX build.

## Decision outcome

One HTML file per screen with Tailwind classes, `<a href>` links between screens and vendored **Alpine.js** for local state.

## Consequences

- Branching affects one file per screen; no build step.
- Alpine directives run JS, so rejecting `<script>` is hygiene only; the sandboxed second origin is the real boundary (see architecture.md §6).
- `alpinejs` is vendored into dist.

Source: D6 in [architecture.md](../architecture.md).
