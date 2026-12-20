# 0002. MCP SDK v2 with stdio transport

Status: accepted
Date: 2026-12-20

## Context and problem

We need an MCP server library and transport for the shim. The v1 SDK only gets fixes.

## Considered options

- MCP SDK v2 (`@modelcontextprotocol/server`, 2026-07-28 spec), stdio.
- v1 SDK.
- SSE.

## Decision outcome

Use MCP SDK v2 (`@modelcontextprotocol/server`, spec 2026-07-28) with the stdio transport.

## Consequences

- We follow the current SDK rather than a fix-only line.
- Zod 4 is already a dependency of the SDK, so tool and file schemas reuse it.
- The shim stays a stdio server per agent session.

Source: D2 in [architecture.md](../architecture.md).
