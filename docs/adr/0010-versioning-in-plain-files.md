# 0010. Versioning in plain files, committed with git

Status: accepted
Date: 2026-12-20

## Context and problem

Twin history must give readable diffs in PRs and survive clones.

## Considered options

- Hash manifest plus content-addressed objects plus per-round branch copies, committed with normal git.
- isomorphic-git hidden refs (not pushed, lost on clone).
- Auto-commits.

## Decision outcome

Plain files: a hash manifest, content-addressed objects (`.objects/`) and per-round branch copies (`rounds/*/branches/`), committed with normal git. Merge copies the winning branch's files into `twin/` and appends a version; a changed base hash makes the agent rebase. No three-way merges.

## Consequences

- History travels with the repo and reads in PRs.
- `.objects/` and `rounds/*/branches/` can be gitignored for lean diffs; the default is to commit them.

Source: D10 in [architecture.md](../architecture.md).
