# 0012. Screenshots and checks with playwright-core

Status: accepted
Date: 2026-12-20

## Context and problem

We need device emulation, auto-waiting screenshots and contrast checks.

## Considered options

- `playwright-core` with system Chrome.
- Puppeteer.
- Raw CDP.

## Decision outcome

Use `playwright-core` with the system Chrome, else `chromium-headless-shell` (~100 MB) installed by `kostprobe doctor`, never lazily in a tool call. Missing browser gives `E_BROWSER`. axe-core handles contrast.

## Consequences

- No surprise download during a tool call.
- Users without Chrome must run `kostprobe doctor` first.

Source: D12 in [architecture.md](../architecture.md).
