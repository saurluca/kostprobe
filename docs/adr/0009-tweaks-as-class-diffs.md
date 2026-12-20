# 0009. Tweaks as Tailwind class diffs

Status: accepted
Date: 2026-12-20

## Context and problem

Visual tweaks in the review UI must yield minimal, reviewable diffs and keep values on the project's tokens.

## Considered options

- Class diffs resolved against source offsets.
- Free CSS edits.
- Ids written to disk.

## Decision outcome

parse5 source offsets are injected as `data-kp-src` at serve time only. Edits are resolved with `tailwind-merge` and written with `magic-string`. Sliders step through the theme scale.

## Consequences

- Diffs stay small and on-token.
- No ids or markers are persisted in the files.
- Dependencies `parse5`, `magic-string`, `tailwind-merge` join the runtime list.

Source: D9 in [architecture.md](../architecture.md).
