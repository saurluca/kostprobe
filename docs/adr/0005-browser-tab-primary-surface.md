# 0005. Browser tab as the primary review surface

Status: accepted
Date: 2026-12-20

## Context and problem

Reviewers need to see the current version next to 1–3 items in phone frames. The Claude Code CLI and Codex TUI do not render MCP Apps, and two prototypes do not fit a host-sized iframe.

## Considered options

- Browser tab served by the daemon.
- MCP Apps first.

## Decision outcome

The browser tab is the primary surface. An MCP Apps "round card" comes later.

## Consequences

- Works in every agent host, including terminal ones.
- One inbox tab covers all sessions and projects.
- MCP Apps support is deferred.

Source: D5 in [architecture.md](../architecture.md).
