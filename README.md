# Kostprobe

*German for "a taste, a sample".*

A local-first MCP server and web UI for coding agents. Before the agent writes production code, you pick between clickable prototypes. Your taste is remembered in git, so you decide each thing only once.

Status: 0.x. Phases 1–2 work (twin, rounds, merge, taste memory).

## Start

```sh
cd your-app
npx kostprobe init        # or: bunx kostprobe init
claude mcp add kostprobe -- npx -y kostprobe mcp   # init prints this, plus Codex and Cursor variants
```

## Run from source

```sh
git clone https://github.com/saurluca/kostprobe && cd kostprobe
bun install && bun run build
cd /path/to/your/app && node /path/to/kostprobe/packages/kostprobe/dist/cli.js init
```

`init` prints the MCP command for your agent, for example:

```sh
claude mcp add kostprobe -- node /path/to/kostprobe/packages/kostprobe/dist/cli.js mcp
```

Then ask your agent for options on a screen. It opens a round in your browser; you pick, it merges.

| Doc | What |
|---|---|
| [PRD](docs/prd.md) | Problem, goals, flows |
| [Architecture](docs/architecture.md) | Decisions and why |
| [Spec](docs/spec.md) | Tools, file formats, HTTP, UI behaviour: the contract |
| [Plan](docs/plan.md) | Phases and tickets |
| [Engineering](docs/engineering.md) | Tooling, tests, CI, security |
| [AGENTS.md](AGENTS.md) | Rules for coding agents |

