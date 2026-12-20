# 0007. Blocks as <kp-block> expanded by the daemon

Status: accepted
Date: 2026-12-20

## Context and problem

Screens need reusable parts that later map to React: block = component, attributes = props, slot = children.

## Considered options

- `<kp-block name="card" title="…">slot</kp-block>` expanded by the daemon.
- Shadow-DOM web components (they block Tailwind).
- Nunjucks (breaks source mapping).

## Decision outcome

Blocks are written as `<kp-block name="card" title="…">slot</kp-block>` and expanded by the daemon at serve and export time.

## Consequences

- Tailwind classes keep working inside blocks.
- Source mapping for tweaks is preserved.
- Mapping to React components later is direct.

Source: D7 in [architecture.md](../architecture.md).
