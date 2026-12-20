# 0003. Async rounds with a ~45 s await_feedback

Status: accepted
Date: 2026-12-20

## Context and problem

Client tool-call timeouts differ: Cursor CLI about 60 s, Codex 60–300 s (third-party measurements). Only Claude Code supports MCP Tasks. A human reviewing a round can take far longer than any timeout.

## Considered options

- Async rounds: `start_round` returns at once, `await_feedback` returns within ~45 s.
- One blocking call (TasteLab's approach).
- MCP Tasks as the core path.

## Decision outcome

`start_round` returns immediately. `await_feedback` returns within about 45 s with `pending` plus partial results, and the agent calls it again. Progress notifications are sent when the client gives a progress token.

## Consequences

- Works within the shortest known client timeout.
- Agents must loop on `await_feedback`; the skill has to teach this.
- No dependency on MCP Tasks support.

Source: D3 in [architecture.md](../architecture.md).
