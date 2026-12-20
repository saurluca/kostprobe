# Contributing

Thanks for helping. Kostprobe is early. Please open an issue before starting large changes.

## Setup

```
corepack enable
bun install --frozen-lockfile
bun run check
```

You need Node ≥ 22.12. The E2E tests need Chrome (or run `npx playwright install chromium-headless-shell`).

## Making a change

1. Pick or open an issue. Check `docs/plan.md` for the current phase.
2. Branch from `main`: `feat/<short-slug>` or `fix/<short-slug>`.
3. Write a failing test, then the code. See `docs/engineering.md` §4 for which kind of test fits.
4. Run `bun run check:full`.
5. Open a PR with a conventional-commit title (`feat(ui): …`). We squash-merge.

Changing a tool, file format or HTTP route? Update `docs/spec.md`, run `bun run contracts:update`, and add a migration if a file format changed.

## Adding a Tailwind setup (fixture)

Add `fixtures/<name>/` with exact version pins and a minimal theme, add it to the fixtures matrix, and commit the golden files with `vitest -u`. Say in the PR what the setup covers.

## Code of conduct

This project follows the [Contributor Covenant 2.1](https://www.contributor-covenant.org/version/2/1/code_of_conduct/). Report problems via a private GitHub security advisory or to the maintainers listed in the repository.
