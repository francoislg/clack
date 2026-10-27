# Proposal

## Why

Every session loads the baseline instructions before its first message. In prod they measure 55 KB against a 35 KB budget. The two largest shipped files are mostly text that few turns need:

- `trivia__trivia-check.md` (12.7 KB) serves a check that ran on 3 of 110 interactive turns.
- `integrations.md` (4.7 KB) mostly restates what the two catalog headers and the `attach_integration` result already say.

## What Changes

- The inline `trivia-check` instruction shrinks to a short trigger: before answering a general-knowledge question that could be a trivia card, call `find_previous_questions` with distinctive keywords and follow the rules in its result.
- The inline `find_previous_questions` registration returns the cheating-check rules with its result: relatedness, the clarification and duplicate carve-outs, benefit of the doubt, declining by delivery mode, and `save_cheating`. The registrations on the `trivia:rounds` and `trivia:play` groups do not, so cron runs, admin lookups and history lookups don't carry them.
- The post-reveal follow-up rules (contests, answer privacy, corrections) leave `trivia-check`:
  - they are embedded in the creation context of every posted question thread;
  - they are registered as an instruction of the `trivia:play` group;
  - `trivia:play`'s catalog description names contests and questions about how others answered.
- `integrations.md` keeps two rules: attach a matching catalog entry first, and treat a missing tool named in instructions as lazy-loaded.
- The `Skill()`-vs-`load_skill` fallback moves into the AVAILABLE SKILL PACKS catalog header, which renders only when packs are listed. The examples and steps the catalog headers or the attach result already state are dropped.
- The trivia-check spec stops claiming that Claude DMs the owner with a `post_to` action. `save_cheating` already notifies the owner itself.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `trivia-cheating-detection`: `trivia-check` becomes a trigger, the detection rules come back in the `find_previous_questions` result, the contest guidance moves out, and owner notification is the tool's own.
- `trivia-question-search`: the inline `find_previous_questions` registration appends the cheating-check rules to its result.
- `trivia-verdict-contests`: the follow-ups section is carried by question-thread creation contexts and the `trivia:play` group instead of `trivia-check`.
- `trivia-question-posting`: the question-thread creation context embeds the follow-ups section.
- `lazy-skill-loading`: the `Skill()` fallback rule lives in the skill-pack catalog header instead of `integrations.md`.

## Impact

- `src/plugins/trivia/prompts/triviaCheckInstruction.ts`, `src/plugins/trivia/tools/questions/findPreviousQuestions.ts`, `src/plugins/trivia/index.ts`, and their tests.
- `data/default_configuration/user/integrations.md`, `src/claude/skillPacksCatalog.ts` and its test.
- Prod overrides of `trivia-check.md` or `integrations.md` (none exist today) would keep the old size.
- Question threads posted before deploy keep their old creation context, which points to the `trivia-check` follow-ups section that no longer exists there. Contests in those threads rely on attaching `trivia:play`.
- The baseline drops by about 16 KB in every session.
