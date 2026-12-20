# Kostprobe — rough PRD (v0)

**Kostprobe** (German for "a taste, a sample"). Open-source from day 1, TypeScript, MCP server plus local web UI. Built from scratch; PostHog's TasteLab (https://github.com/PostHog/tastelab) has no license, so no fork.

## 1. Problem

The developer is also the designer. Agent-driven UI work causes decision fatigue:

- too many options per round,
- repeating the same corrections round after round (nothing is remembered in a usable way),
- approving sketches that then look different in the real app,
- every round rebuilds throwaway sketches from scratch.

## 2. Goal and success

Reduce cognitive load and decision fatigue so one person ships faster, better-looking apps.

- Fewer rounds per feature over time (measured from the round log).
- A round takes about 1 minute for routine choices.
- The agent's predicted verdicts match the human's more often over time.

## 3. Principles

1. **Ask only when it matters.** New features and broad design questions: always a round. Small, clear changes: no round. Never ask per button.
2. **Few, pre-picked options.** 1–2 rough click prototypes per round (max 3), one pre-picked as the agent's recommendation.
3. **Decide once.** Every reason becomes a candidate taste rule, kept in git.
4. **Looks like the app.** Prototypes use the project's own tokens and fonts.
5. **Grows, never restarts.** A living prototype is edited, not regenerated.
6. **Diverge, then refine.** First round: very different directions. Later rounds: zoom into the winner.
7. **Works alone.** Sharing and hosting are optional add-ons; the core needs nothing but the laptop.

## 4. Users

- **Primary:** developer-designer on a laptop, next to Claude Code / Codex / Cursor.
- **Secondary:** co-founders and others who vote by link on their phone, no login. They advise; the owner decides.

## 5. Core concepts

| Concept | What it is |
|---|---|
| **App twin** | A living HTML + Tailwind copy of the app, for prototyping. Grows over time. |
| **Blocks** | Reusable prototype components (card, header, nav) shared by twin screens. |
| **Version** | A numbered snapshot of the whole twin. Linear history, compare, roll back. |
| **Round** | One decision. Opens short-lived **branches** of only the affected screen or block. |
| **Branch** | A temporary variant of one part. The winner merges into a new version; losers are archived with their reasons. |
| **Taste ledger** | `taste/` folder in the repo: rules with evidence, status (proposed, accepted, stale, retired) and scope. |

Example: version 12 has 30 screens. A round on the progress screen opens branches A and B of that one screen. You pick B with "calmer, fewer numbers". B merges into version 13. A is archived with its reason, and "fewer numbers on progress screens" is proposed as a rule.

## 6. Key flows

1. **Setup:** `npx kostprobe init`. Reads Tailwind/NativeWind config, CSS vars and fonts. You choose how the twin starts:
   - build it from the code once,
   - recreate it from screenshots,
   - or let it grow with each feature.
2. **Round:**
   1. The agent checks the ledger and decides whether a round is needed.
   2. It builds 1–2 branches and marks one as recommended.
   3. A browser tab (or the in-chat view) shows them clickable, next to the current version.
   4. You pick, give one reason chip or a short note, and optionally tweak tokens directly (spacing, colour, text). Tweaks save into the branch.
   5. The agent merges, proposes rules, and you confirm them with one tap.
3. **Share:** one click creates an expiring, unguessable link (no login) to a static snapshot. Co-founders tap through and vote with an optional comment. You see the votes and make the call.
4. **To the app:** the agent uses the merged prototype as the spec, writes the real code (any web or RN stack), screenshots the result and compares it to the prototype. Mechanical HTML→RN conversion is a later experiment.

## 7. Agent interface (MCP, async)

- `start_round` returns immediately (`round_id`, URL).
- `await_feedback` long-polls and returns partial results.
- `get_taste`, `propose_rules`, `list_rounds`, `twin_read`, `twin_write`, `screenshot`, `check` (contrast, off-token values, near-duplicate variants).
- A shipped skill tells agents when to ask, to diverge first, to keep to 1–2 options and to read the ledger first.

## 8. Storage

Everything lives in the repo as plain files:

- `kostprobe/twin/` holds the HTML/Tailwind screens and blocks, versioned through its own history plus git.
- `kostprobe/taste/` holds the ledger (JSON plus a rendered markdown).
- `kostprobe/rounds/` holds the round log and feedback, as append-only JSONL.

No database and no telemetry.

## 9. Hosting add-on

- Connect Cloudflare Pages or Vercel once, with a token stored in the OS keychain.
- After that, sharing uploads a static snapshot in the background.
- Links expire. The snapshot contains only prototype HTML, never app data.

## 10. Out of scope for v1

- ML taste models
- Figma/Paper sync
- multi-user accounts
- real-time co-editing
- automatic HTML→RN conversion
- a Storybook adapter
- pixel diffing

## 11. Open questions

- Is the clickable twin rendered with plain HTML pages plus links, or as a small SPA with routes and state?
- Do direct tweaks save as diffs on Tailwind classes, or as free edits?
- In-chat view (MCP Apps) or browser tab first?
- Should a real-app adapter (Expo web route) be part of v1 or v2?

## Sources

User interview, Dec 2026. Research: TasteLab repo, Agentation, Claude Code `/design`, Google Stitch, MCP Apps, and work on pairwise preference and design fixation.
