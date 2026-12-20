# Security policy

## Supported versions

The latest minor release receives security fixes.

## Reporting a vulnerability

Please report privately via **GitHub → Security → Report a vulnerability** on this repository. Do not open a public issue. We aim to acknowledge within 72 hours and to agree on a fix and disclosure date with you.

## Threat model in short

- The daemon listens on 127.0.0.1 only. It requires a per-launch token and rejects foreign `Host` and `Origin` headers.
- Prototypes run on a separate origin, sandboxed, with no access to the daemon API.
- Kostprobe reads and writes only inside `<project>/kostprobe/`. Compiling Tailwind runs your project's own Tailwind config, as your build does.
- Share links are opt-in. They contain static prototype files only, are unguessable and expire.

Details: `docs/engineering.md` §6.
