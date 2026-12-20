# Security policy

## Supported versions

The latest minor release receives security fixes.

## Reporting a vulnerability

Please report privately via **GitHub → Security → Report a vulnerability** on this repository. Do not open a public issue. We aim to acknowledge within 72 hours and to agree on a fix and disclosure date with you.

## Threat model in short

- The daemon listens on 127.0.0.1 only. It requires a per-launch token and rejects foreign `Host` and `Origin` headers.
- Prototypes run on a separate origin, sandboxed, with no access to the daemon API.
- The daemon writes only inside `<project>/kostprobe/` (and `~/.kostprobe/`). `kostprobe init` additionally writes the skill files, an AGENTS.md section and `.gitignore` lines, after showing a diff and asking. Compiling Tailwind runs your project's own Tailwind config, as your build does.
- Share links are opt-in. They contain static prototype files only, are unguessable and expire.

Details: `docs/engineering.md` §6.
