# 0008. Tailwind compiled on the server with the project's own install

Status: accepted
Date: 2026-12-20

## Context and problem

Prototypes must match the app's Tailwind version and theme. Tailwind is never bundled by Kostprobe; it is resolved from the user's project.

## Considered options

- Compile with the project's install via `createRequire(projectRoot)`.
- Browser build (no config, no plugins).
- Bundle our own Tailwind.

## Decision outcome

v4: `@tailwindcss/node` `compile()`/`build()`, with class candidates first extracted by the project's `@tailwindcss/oxide` `Scanner`. v3: PostCSS with raw content. The NativeWind v4 preset goes through the v3 path. Tailwind's own benchmark: ~100 ms full build, <5 ms incremental.

## Consequences

- Same version and theme as the app.
- The v4 Node API is internal and may change between minors: version-check it, keep one adapter per major, test matrix (v3, v4.0, v4.1+).
- NativeWind v5 (RC) waits until stable; NativeWind-only helpers are shimmed to CSS or warned about.
- Compiling runs the project's own config code, like its build does.

Source: D8 in [architecture.md](../architecture.md).
