---
name: kostprobe
description: Use before writing or changing user-facing UI when the direction is not yet clear (new feature, new screen, broad redesign, new visual style or tone). Shows the human 1–2 clickable prototypes, collects their pick, and remembers their taste. Skip it for small, clear changes.
---

# Kostprobe: ask for taste before you build UI

The human is often developer and designer at once, so their attention is the scarcest resource. Use it only where it matters, and never ask twice about something they already decided.

## 1. Decide whether a round is needed

Run a round when **any** of these is true:
- a new feature or screen with no existing pattern in the twin,
- a broad change to layout, visual style, tone of copy or a flow,
- the human asked to see options,
- the taste ledger has no rule covering the choice, and the choice is visible to users.

Do **not** run a round when:
- the change is small and clear (a bug fix, spacing that follows an existing pattern, a copy fix),
- an accepted taste rule already decides it (follow the rule, and mention its id, e.g. `t3`, in your reply),
- you would be asking about a single button or detail. Batch details into the next real round.

## 2. Before building options

1. Call `get_taste` for the affected screens. Treat accepted rules as requirements. Proposed rules are hints.
2. Call `twin_read`. Branch from the existing screens and blocks. Never rebuild the twin from scratch.
3. If a screen the round touches is missing from the twin, create it first, following the `bootstrap` mode in `kostprobe/config.json`, and write it with `twin_write` (with a `note` such as `bootstrap: settings`) before `start_round`:
   - **`grow`** (default): recreate only the screens this round touches, plus the blocks they share (header, tab bar). Approximate is fine; the human compares options, not pixels.
   - **`code`**: read the screen's source (route, components, styles) and port it to HTML with the same Tailwind classes. Keep copy, order and states as in the code. Turn shared components into blocks.
   - **`screenshots`**: rebuild the screen from the images the human gave you, using theme tokens that match. If no image covers the screen, ask for one instead of guessing.

   In every mode: link the screens with `kp:screen/…`, set `tags`, and never invent features the app doesn't have.

## 3. Build 1–2 options (3 at most)

- **First round on a topic: diverge.** The options must differ in structure (layout, hierarchy, interaction model), not in colour or spacing. Write a one-sentence `bet` for each: the hypothesis it tests.
- **Later rounds: refine.** Start from the winner and change one or two things.
- Mark one option as `recommended`: the one you would ship. The human should be able to just agree.
- Use real copy in the project's language, never lorem ipsum. Use theme tokens only, no arbitrary values such as `p-[13px]`.
- Make it clickable where the feeling depends on it (navigation, toggles, empty and filled states). Keep it quick and rough.
- Add at most 2 `questions` (single, multi or text) only for what a prototype can't show.

### Twin format

Twin paths are POSIX, relative to `kostprobe/twin/`, and start with `screens/`, `blocks/` or `assets/`.

- **Screen** (`screens/<id>.html`): write only the `<body>` content, optionally with `<title>` and `<meta name="kp-screen" content='{"name":"Settings","route":"/settings","tags":["settings"]}'>`. The daemon injects the CSS, fonts and Alpine. `tags` scope taste rules, so set them.
- **Block** (`blocks/<id>.html`): a fragment for repeated parts. Use it as `<kp-block name="<id>" title="…">…</kp-block>`; inside the block, `{{title}}` is the escaped attribute and `<kp-slot></kp-slot>` the children. No logic, no loops, nesting depth ≤ 8.
- **Links:** `<a href="kp:screen/<id>">`. A link to a missing screen is a `broken-link` issue.
- **State:** Alpine only (`x-data`, `x-show`, `x-on`, `x-model`), in memory. No `<script>` tags and no `on*=` handlers (`E_SCRIPT`), no `localStorage`.
- **Assets** (`assets/…`): images and fonts, sent as `base64`.
- Each item in `start_round` lists only the files it changes or adds, and an `entry` screen where the reviewer lands.

## 4. Run the round without blocking yourself

1. `start_round` with a short `title` and a `brief` (what is being decided and why). It checks every option and rejects with `E_CHECK` if any issue is an `error`: fix those and call again. Tell the human in one line what is being decided and give them the URL. If the decision no longer matters, call `cancel_round`.
2. Call `await_feedback({ roundId })`. It returns within 45 s. While the status is `pending`, call it again; if you have other work that doesn't depend on the decision, do it between calls. Never sleep or poll the URL yourself.
3. When the result arrives:
   - **`on_track`:** `merge_round`, then implement. If it fails with `E_BASE_CHANGED`, the twin changed since the round started: rebuild the listed files on the new version and run the round again.
   - **`refine`:** apply the reasons and tweaks and run one more round, smaller.
   - **`rethink`:** go back to step 3 and diverge again, avoiding whatever was rejected.
4. The `tweaks` are the human's precise values. They are already in the winner's branch files, so `merge_round` carries them into the twin; carry them exactly into the real code too.
5. If `await_feedback` returns `cancelled`, stop and ask the human what they want instead.
6. **Share** only when the human asks to get others' votes. If you run in a cloud container and the round link points to `127.0.0.1`, the human can't open it: tell them to set `KOSTPROBE_TUNNEL=1` in the MCP config (round links then become `https://….trycloudflare.com/…` that they can open and pick in as usual). `E_TUNNEL` means the tunnel didn't come up; give the human its hint. For guest votes, `share_round({ roundId })` returns a public link that expires (default 72 h). Give it to the human. Guest votes arrive as `vote` events and in `result.guestVotes`; they advise, the human still decides. `E_NO_SHARE_ADAPTER` means the human must run `kostprobe connect cloudflare` once; don't retry until they have. The link is public: never share a round with secrets or personal data in it.
7. To go back to an earlier version (only when the human asks): `twin_read({ version })`, then `twin_write({ files, replace: true, note: "rollback to v<N>" })`. This adds a new version; history is never rewritten.

## 5. Learn

- After each completed round, call `propose_rules` with 1–3 rules drawn from the reasons, notes and tweaks. If the evidence supports or contradicts an existing rule, pass its `ruleId` and `polarity` instead of proposing a new one.
- Each rule is short and imperative, scoped as narrowly as the evidence allows, and quotes the human where it can.
- Never propose a rule the human didn't give you evidence for.

## 6. Build the real thing

- Treat the merged prototype as the spec. Implement it in the project's real stack, keeping class names where the stack uses Tailwind.
- Then compare the real screen with the merged twin screen: call `screenshot` with `{ target: { path: "screens/<id>.html" } }` and again with `{ target: { url: "http://127.0.0.1:<port>/<route>" } }` while the app runs locally, and fix visible differences before saying you're done. If it answers `E_BROWSER`, ask the human to run `kostprobe doctor`.
