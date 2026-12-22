# Kostprobe

*German for "a taste, a sample".*

A local-first MCP server and web UI for coding agents. Before the agent writes production code, you pick between clickable prototypes. Your taste is remembered in git, so you decide each thing only once.

Status: 0.x. Phases 1–2 work (twin, rounds, merge, taste memory).

## Start

Using a coding agent? Give it this: *"Install kostprobe in this project, following https://raw.githubusercontent.com/saurluca/kostprobe/main/docs/install.md"*.

```sh
cd your-app
npx kostprobe init        # or: bunx kostprobe init
claude mcp add kostprobe -- npx -y kostprobe mcp   # init prints this, plus Codex and Cursor variants
```

## Remote sessions (cloud containers)

When your agent runs in a cloud container (for example a Claude Code cloud session), your browser can't reach the container's `127.0.0.1`. Turn on tunnel mode:

```sh
claude mcp add kostprobe -e KOSTPROBE_TUNNEL=1 -- npx -y kostprobe mcp
```

The daemon then opens two temporary [Cloudflare quick tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/), one for the review UI and one for the prototypes. Round links become `https://….trycloudflare.com/r/…`. No Cloudflare account is needed. It uses `cloudflared` from PATH, or downloads a pinned, checksum-verified build (Linux). The first round waits about 20 s for the tunnel. Anyone with the link can open the page shell and the prototypes, but reading or changing rounds needs the token in the link's `#t=` fragment, which browsers never send to a server.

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

