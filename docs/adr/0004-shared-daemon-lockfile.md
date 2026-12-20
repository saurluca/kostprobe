# 0004. One shared daemon found via lockfile

Status: accepted
Date: 2026-12-20

## Context and problem

Several agent sessions run in parallel, each with its own stdio shim. They should share one review tab and not clash on ports.

## Considered options

- One daemon per user, discovered through a lockfile.
- One server per session (TasteLab's default).

## Decision outcome

Lockfile `~/.kostprobe/daemon.json` with `{port,pid,token,version}`. The shim spawns the daemon detached if it is missing. The daemon binds 127.0.0.1, checks the Host header and requires a per-launch token.

## Consequences

- Parallel sessions share one inbox tab; no port clashes.
- Daemon lifecycle risks: stale lockfile, version skew. Mitigation: health check plus pid check, restart when no round is open, `kostprobe doctor`.
- Files are the source of truth, so a daemon crash loses nothing.

Source: D4 in [architecture.md](../architecture.md).
