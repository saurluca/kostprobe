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
3. If the twin is empty, follow the `bootstrap` mode in `kostprobe/config.json`: `grow` (build only the screens you need), `code` (recreate the affected screens from the source code) or `screenshots` (recreate them from the images the human gave you).

## 3. Build 1–2 options (3 at most)

- **First round on a topic: diverge.** The options must differ in structure (layout, hierarchy, interaction model), not in colour or spacing. Write a one-sentence `bet` for each: the hypothesis it tests.
- **Later rounds: refine.** Start from the winner and change one or two things.
- Mark one option as `recommended`: the one you would ship. The human should be able to just agree.
- Use real copy in the project's language, never lorem ipsum. Use theme tokens only, no arbitrary values.
- Make it clickable where the feeling depends on it (navigation, toggles, empty and filled states), using `kp:screen/` links and Alpine. Keep it quick and rough: one screen per file, blocks for repeated parts.
- `start_round` runs `check` and rejects with `E_CHECK` if any issue is an `error`. Fix those issues and call `start_round` again.

## 4. Run the round without blocking yourself

1. `start_round`. Tell the human in one line what is being decided and give them the URL. If the decision no longer matters, call `cancel_round`.
2. Call `await_feedback` in a loop. If you have other work that doesn't depend on the decision, do it between calls.
3. When the result arrives:
   - **`on_track`:** `merge_round`, then implement.
   - **`refine`:** apply the reasons and tweaks and run one more round, smaller.
   - **`rethink`:** go back to step 3 and diverge again, avoiding whatever was rejected.
4. The `tweaks` are the human's precise values. They are already in the winner's branch files, so `merge_round` carries them into the twin; carry them exactly into the real code too.
5. If `await_feedback` returns `cancelled`, stop and ask the human what they want instead.

## 5. Learn

- After each completed round, call `propose_rules` with 1–3 rules drawn from the reasons, notes and tweaks. If the evidence supports or contradicts an existing rule, pass its `ruleId` and `polarity` instead of proposing a new one.
- Each rule is short and imperative, scoped as narrowly as the evidence allows, and quotes the human where it can.
- Never propose a rule the human didn't give you evidence for.

## 6. Build the real thing

- Treat the merged prototype as the spec. Implement it in the project's real stack, keeping class names where the stack uses Tailwind.
- Then `screenshot` the real app (a URL) and the twin screen, compare the two yourself, and fix any visible differences before saying you're done.
