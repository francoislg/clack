# Tasks

## 1. Bounds

- [x] 1.1 Raise the choice-bounds ceiling from 4 to 8 in `validateTriviaChoicesConfig` (`core/configParsers/axisCheckers.ts`), the workspace zod schema in `tools/games/setWorkspaceConfig.ts`, the bounds text in the `upsert_game` / `upsert_season` descriptions, and the comments in `core/configTypes.ts`, `core/configParsers/axes.ts`, `core/types.ts`; keep `DEFAULT_TRIVIA_CHOICES` at `{ min: 4, max: 4 }`; verify with parser and tool tests (`{ min: 2, max: 8 }` accepted, `{ min: 5, max: 9 }` rejected at every tier)

## 2. Buttons

- [x] 2.1 Extend `CHOICE_NUMBER_EMOJI` in `answerTypes/choice.ts` to `1️⃣`–`8️⃣`; verify with a test that an 8-option question gets 8 buttons labeled `1️⃣`–`8️⃣`, and that a save with 8 options passes when the bounds allow it

## 3. Docs and checks

- [x] 3.1 Update the choice-bounds axis text in `docs/trivia.md` to `2 ≤ min ≤ max ≤ 8`
- [x] 3.2 Run `npm run check` and `openspec validate trivia-choice-count-up-to-eight --strict`
