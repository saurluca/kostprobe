# 0013. Agent guidance via MCP instructions, SKILL.md and plugin

Status: accepted
Date: 2026-12-20

## Context and problem

The tool must work in Claude Code, Codex and Cursor, which load guidance differently.

## Considered options

- MCP `instructions`, one SKILL.md, a Claude Code plugin and an AGENTS.md pointer together.
- Duplicating the skill via MCP and the plugin at once (it shows up twice).

## Decision outcome

MCP `instructions` (key rules in the first 512 characters, ≤4,096 in total); one `SKILL.md` that `init` writes to `.agents/skills/` and `.claude/skills/` (skipped when the Claude Code plugin is installed); a Claude Code plugin in the repo; a 3-line AGENTS.md pointer.

## Consequences

- Covers Claude Code, Codex and Cursor.
- The skill must not appear twice, hence the skip rule.
- The skill carries rules such as 1–2 options and "diverge first".

Source: D13 in [architecture.md](../architecture.md).
