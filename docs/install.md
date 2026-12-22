# Install kostprobe (instructions for coding agents)

You are a coding agent asked to set up kostprobe in the user's project. Follow these steps in order. Ask the user only where a step says so.

## 1. Check the basics

- Node 22.12 or newer: `node --version`.
- The project uses Tailwind CSS v4 (kostprobe compiles prototypes with the project's own Tailwind). If it doesn't, tell the user and stop.

## 2. Create the twin

From the project root:

```sh
npx -y kostprobe@latest init --yes
```

This creates `kostprobe/` (config and the HTML "app twin"). It prints MCP config snippets; you can ignore them and use step 3.

## 3. Register the MCP server

Add this entry to `.mcp.json` in the project root. Create the file if it's missing; keep any other servers already in it.

Local machine (the user's browser runs on the same computer):

```json
{ "mcpServers": { "kostprobe": { "command": "npx", "args": ["-y", "kostprobe@latest", "mcp"] } } }
```

Cloud container or other remote session (the user's browser can't reach this machine's `127.0.0.1`). Add tunnel mode; it needs kostprobe 0.2.0 or newer:

```json
{ "mcpServers": { "kostprobe": { "command": "npx", "args": ["-y", "kostprobe@latest", "mcp"], "env": { "KOSTPROBE_TUNNEL": "1" } } } }
```

How to tell which one you need: if you run in a container or a cloud session (for example a Claude Code cloud session), use the second one.

## 4. Make it stick

- Commit `kostprobe/` and `.mcp.json`. In a cloud session, files that aren't committed are gone next time.
- **MCP servers load when a session starts.** The kostprobe tools appear in the *next* session (or after a reconnect in `/mcp`), not in the current one. Tell the user this, so they open a new session.
- In a cloud session, tunnel mode needs outbound network access to Cloudflare (`*.trycloudflare.com`, `*.argotunnel.com`, port 7844). If the environment's network access is restricted, tell the user to allow it (for Claude Code: environment settings, network access "Full").

## 5. Check it works (in the new session)

- The kostprobe tools are listed (for example `twin_read`, `start_round`).
- Call `start_round` with a small round. Its `url` is `http://127.0.0.1:…` locally, or `https://….trycloudflare.com/…` in tunnel mode. In tunnel mode the first round can take about 20 s.
- `E_TUNNEL` means the tunnel didn't come up: give the user the error's `hint`. The usual cause is blocked network access.

## 6. Use it

The tool descriptions and the skill in [`skills/kostprobe/SKILL.md`](../skills/kostprobe/SKILL.md) explain the workflow. In short: write or update the twin, start a round with 2–3 options, wait with `await_feedback`, then `merge_round` the pick and build it in the real code.
