# Tasks

## 1. Trivia check as a trigger

- [x] 1.1 In `src/plugins/trivia/prompts/triviaCheckInstruction.ts`, split `BASE_TRIVIA_CHECK_INSTRUCTION`:
  - `TRIVIA_CHECK_INSTRUCTION` becomes the short trigger defined in spec `trivia-cheating-detection` (under 1,500 bytes, no `FOLLOW_UP_GUIDANCE`).
  - The new exported `CHEATING_CHECK_RULES` holds the procedure, relatedness, the carve-outs (with the shared example constants and `DUPLICATE_INQUIRY_GUIDANCE`), benefit of the doubt, the decline by mode with one short example each, silent `save_cheating` with no `post_to`, and a pointer to `trivia:play` for contests.
  - Update the file's header comment.
  - Verify: tests in `triviaCheckInstruction.test.ts` assert the size bound, the trigger wording, that the rules contain the carve-out examples, and that `TRIVIA_CHECK_INSTRUCTION` does not contain `FOLLOW_UP_GUIDANCE`.
- [x] 1.2 `createFindPreviousQuestionsTool` takes an optional `resultGuidance`. When set, every result (errors too) gets it as a second text content block after the payload. Verify: unit tests in the tool's test file cover a result with guidance (the second block equals the guidance) and one without (a single block).
- [x] 1.3 In `src/plugins/trivia/index.ts`, register an inline `find_previous_questions` instance built with `resultGuidance: CHEATING_CHECK_RULES`, and keep the plain shared instance on `trivia:rounds` and `trivia:play`. Verify: the wiring test asserts the inline registration returns the rules and the group registrations don't.

## 2. Follow-ups out of the baseline

- [x] 2.1 `PENDING_QUESTION_CREATION_CONTEXT` embeds `FOLLOW_UP_GUIDANCE` in place of the pointer to the `trivia-check` follow-ups section. Verify: a test asserts the creation context contains `FOLLOW_UP_GUIDANCE` and still contains both carve-out example constants.
- [x] 2.2 `index.ts` registers `play.addInstruction("user", "follow-ups", FOLLOW_UP_GUIDANCE)`, and `getTriviaPlayDescription()` names contesting a revealed verdict and asking how other players answered. Verify: the wiring test asserts the `trivia:play` instruction, and a test asserts the description text.

## 3. integrations.md and the skill-pack header

- [x] 3.1 Rewrite `data/default_configuration/user/integrations.md` down to the attach-first rule (including `clack:<group>` entries) and the missing-tool fallback, with no skill-pack sections. Verify: the file is under 1,500 bytes, and `grep -c "skill" data/default_configuration/user/integrations.md` returns 0.
- [x] 3.2 `buildSkillPacksCatalog` (`src/claude/skillPacksCatalog.ts`) adds the `Skill()`-vs-`load_skill` fallback line when it lists at least one pack. Verify: `skillPacksCatalog.test.ts` covers the line being present with packs and absent without.

## 4. Verification

- [x] 4.1 Update docs that describe `trivia-check` or the follow-ups placement (`CLAUDE.md` trivia sections, `src/plugins/trivia/README.md`) to describe the new placement. Verify: `grep -rn "follow-ups section of" CLAUDE.md src/plugins/trivia/README.md` finds no stale reference.
- [x] 4.2 Run `npm run check`: all gates pass, including the served-schema budget test.
- [x] 4.3 Run `openspec validate baseline-instruction-trim --strict`: it passes.
