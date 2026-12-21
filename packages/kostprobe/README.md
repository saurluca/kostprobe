# kostprobe

*German for "a taste, a sample".*

A local-first MCP server and web UI for coding agents. Before the agent writes production code, you pick between clickable prototypes of your app. Your taste is remembered in git, so you decide each thing only once.

Early (0.x): twin, rounds, merge, taste memory and `screenshot` work; `check` and sharing are not built yet.

## Start

Needs Node ≥ 22.12 and a Tailwind (v3/v4) or NativeWind project.

```sh
cd your-app
npx kostprobe init        # or: bunx kostprobe init
```

`init` reads your Tailwind setup, writes `kostprobe/` and the agent skill, and prints the MCP line for your agent:

```sh
claude mcp add kostprobe -- npx -y kostprobe mcp
```

Codex and Cursor snippets are printed too. Then ask your agent for options on a screen: a round opens in your browser, you pick, the agent merges and learns.

Docs, spec and issues: [github.com/saurluca/kostprobe](https://github.com/saurluca/kostprobe).
