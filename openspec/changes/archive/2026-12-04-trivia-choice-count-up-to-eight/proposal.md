# Proposal

## Why

Choice questions are capped at 4 options at every tier. Admins want to run some games or seasons with more options, up to 8, while the default stays at 4.

## What Changes

- The choice-bounds axis (`choices: { min, max }`) accepts `2 ≤ min ≤ max ≤ 8` at the slot, season, game and workspace tiers. The built-in default stays `{ min: 4, max: 4 }`.
- Choice vote buttons use numbered emojis `1️⃣` through `8️⃣`. With the hint button an actions block holds at most 9 elements, within Slack's 25-element limit.
- The evaluator's tell and doubt thresholds already scale with the option count; nothing changes there.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `trivia-choice-questions`: choice records hold 2–8 options; the bounds axis validates `2 ≤ min ≤ max ≤ 8`.
- `trivia-question-posting`: choice buttons are sized 2–8 with numbered emojis through `8️⃣`.
- `trivia-scheduled-prompts`: the step-9 affordance wording describes one numbered button per option.

## Impact

- `core/configParsers/axisCheckers.ts`, `core/configParsers/axes.ts`, `core/configTypes.ts`, `core/types.ts` (bounds and comments).
- `tools/games/setWorkspaceConfig.ts`, `tools/games/upsertGame.ts`, `tools/seasons/upsertSeason.ts` (zod bounds and descriptions).
- `answerTypes/choice.ts` (numbered emojis).
- `docs/trivia.md`.
