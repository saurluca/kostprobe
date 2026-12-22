# Changelog

## [0.2.0](https://github.com/saurluca/kostprobe/compare/v0.1.2...v0.2.0) (2026-12-22)


### Features

* **cli:** kostprobe connect cloudflare (P4-2) ([c3ab3de](https://github.com/saurluca/kostprobe/commit/c3ab3de79c767d57a8f154b5bc0e1a62940b637a))
* **daemon:** screenshot tool with playwright-core (P3-4) ([cfe9d9c](https://github.com/saurluca/kostprobe/commit/cfe9d9ce80fb87605bcc8529530280ed0593dacb))
* **share:** share Worker and share_round with guest vote polling (P4-1, P4-3) ([d8f18d9](https://github.com/saurluca/kostprobe/commit/d8f18d9a279d8dfb625766b2eccc74fb15650866))
* tunnel mode for remote sessions (KOSTPROBE_TUNNEL=1) ([1c9c2b4](https://github.com/saurluca/kostprobe/commit/1c9c2b464a47ef8415349c92f4c670ef8ddc1847))


### Bug Fixes

* **screenshot:** give a cold browser start 25 s, keep the call under 45 s ([ab01a03](https://github.com/saurluca/kostprobe/commit/ab01a0392a68d40de5fedd19f2df883f7c283ef9))

## [0.1.2](https://github.com/saurluca/kostprobe/compare/v0.1.1...v0.1.2) (2026-12-21)


### Bug Fixes

* **mcp:** drop the base64 format that made Claude Code warn on start ([4955a8f](https://github.com/saurluca/kostprobe/commit/4955a8fe14bd25bb7127793d159952c5838f896b))

## [0.1.1](https://github.com/saurluca/kostprobe/compare/v0.1.0...v0.1.1) (2026-12-21)


### Bug Fixes

* **init:** print `bunx kostprobe mcp` when run through bunx ([d07bc8d](https://github.com/saurluca/kostprobe/commit/d07bc8d0d8913cb66512577ba98357b0e1e3c354))

## 0.1.0 (2026-12-20)


### Features

* **cli:** init, doctor and the shipped skill (P1-10) ([505d2fb](https://github.com/saurluca/kostprobe/commit/505d2fb4d14e6b47457e6969d08d54f939e72fd8))
* **daemon:** daemon and shim lifecycle (P1-4) ([eb3b28c](https://github.com/saurluca/kostprobe/commit/eb3b28cde40e6575c373db7001e3d554519d6c2b))
* **daemon:** manual-edit versions, rollback and merge_round (P2-1, P2-2) ([fb00091](https://github.com/saurluca/kostprobe/commit/fb000911cc6fe8a81cae0142210fe75aae09d338))
* **daemon:** round tools, feedback events and /api/rounds (P1-8) ([bec7e1b](https://github.com/saurluca/kostprobe/commit/bec7e1b8af9bf1cbd51ba797b62e3a31d39bc783))
* **daemon:** safe file layer (P1-3) ([264b183](https://github.com/saurluca/kostprobe/commit/264b18319791b9713d5688190ade78d89816e906))
* **daemon:** taste ledger with get_taste, propose_rules and rule routes (P2-3) ([92e0666](https://github.com/saurluca/kostprobe/commit/92e0666bd51f607dab3b5b4829a8ba0ab2ff0b3a))
* **render:** screen renderer and prototype port (P1-6) ([c3fe8e0](https://github.com/saurluca/kostprobe/commit/c3fe8e0725758b69f845bce6ce5484f8e8560270))
* **schema:** Zod schemas, JSON Schemas and migration framework (P1-2) ([0e90369](https://github.com/saurluca/kostprobe/commit/0e90369a457ae922f7b69edda490d7a95433587c))
* **shim:** MCP stdio shim and twin tools (P1-7) ([d31bb13](https://github.com/saurluca/kostprobe/commit/d31bb134092db9b1a53f347a7f404e9d176191c6))
* **tailwind:** Tailwind v3 and NativeWind 4 adapters, fonts from config (P2-5) ([f3dfe48](https://github.com/saurluca/kostprobe/commit/f3dfe486c6651f2850edb5cfc5a2651cdd103dfb))
* **tailwind:** Tailwind v4 adapter using the project's own install (P1-5) ([6ac9986](https://github.com/saurluca/kostprobe/commit/6ac998613cc64e34246736215cc2ce78e9c40ea3))
* **ui:** review UI v0 with inbox, round view and keyboard flow (P1-9) ([2bddb30](https://github.com/saurluca/kostprobe/commit/2bddb30bdc8bf54f11e9bd2af909fa9e1afddbf9))
* wire the review UI to the round API and add the Phase 1 E2E ([6b03689](https://github.com/saurluca/kostprobe/commit/6b036894379973e70fd8dd012a51414ae2fed910))


### Bug Fixes

* list only implemented MCP tools, larger phone frames in the round view ([1a0ddd3](https://github.com/saurluca/kostprobe/commit/1a0ddd3f1d0dd990feb97b066d24dbbbfb36619a))
* start the daemon on first run, print a local MCP command from init ([4ef2361](https://github.com/saurluca/kostprobe/commit/4ef2361610304e9b63aacef80d11f31f9bcf24db))
