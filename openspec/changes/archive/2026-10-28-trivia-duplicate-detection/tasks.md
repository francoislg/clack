## 1. Similarity scoring

- [x] 1.1 Add `src/plugins/trivia/domain/questionSimilarity.ts`: `similarityTerms`, `isNumericAnswer`, `scoreSimilarity`, `classifySimilarity` (named threshold constants) and `findSimilarQuestions` (ranks, filters by class or listing floor), with `questionSimilarity.test.ts`. The tests cover:
  - the three 2026-10-28 pairs (sheep, fishing, future) classifying `similar`;
  - a case/punctuation-only variant classifying `nearIdentical`;
  - "Hercules 12 labors" vs "months with 28 days" not similar (numeric answer);
  - a shared word answer reported as `sameAnswer`;
  - the "France" pair (shared answer, fewer than 2 shared terms) not similar;
  - a draft with no answer forms (boolean, unsettled prediction) reporting no `sameAnswer`.

  Verify: `npm run test:related -- src/plugins/trivia/domain/questionSimilarity.ts`.
- [x] 1.2 Add `similarityAnswer(question): string[]` and `templatedImagePrompt: boolean` to `AnswerTypeHandler`:
  - `boolean.ts`: `[]` and `false`;
  - `choice.ts`: the correct option when keyed, and `true`;
  - `freeform.ts`: expected + acceptable answers when keyed (one private answer-forms list shared with `keywordHaystack`), and `true`.

  Unsettled predictions return `[]`. Extend each handler's existing test file, including a choice correct-option case and an unsettled-prediction case. Verify: `npm run test:related -- src/plugins/trivia/answerTypes/types.ts`.
- [x] 1.3 Tune the thresholds against a read-only snapshot of the production `trivia-clack` `questions.json`, piped over SSH into a scratchpad script; nothing is written on the VM or in the repo. List every pair classified `nearIdentical` or `similar` and confirm today's three repeats plus the Oct 2 head-over-heels pair are caught, with no more than a handful of false positives. Adjust the constants and the 1.1 tests to match, and record the resulting numbers in design.md. If the snapshot can't be pulled, keep the design.md thresholds and say so in the review. Verify: the pair list, attached to the review.

## 2. find_previous_questions similarity mode

- [x] 2.1 Add `tools/questions/similarQuestions.ts` with `isSimilaritySubject(question)` (false for an image-medium question whose handler has `templatedImagePrompt`) and `loadSimilarityCandidates(data, games)` (every game's questions, tagged with their game, non-subjects dropped), with `similarQuestions.test.ts` using the canonical trivia data-layer fake. Cover a templated image row dropped, an image+boolean row kept and a row from each game returned. Verify: `npm run test:related -- src/plugins/trivia/tools/questions/similarQuestions.ts`.
- [x] 2.2 Add the `similaritySearch` option and the `similarTo: { statement, answer? }` argument to `createFindPreviousQuestionsTool`. The mode:
  - loads candidates through `loadSimilarityCandidates`;
  - ignores and reports `games`/`seasons`/`categories`/`keywords`/`posted`;
  - errors with `recentBatchFromNow`;
  - returns rows with `similarity: { score, class, sharedTerms, sameAnswer }`, sorted descending and capped by `limit` (default 10);
  - never adds answer-key fields;
  - has no `similarTo` field when the option is off.

  Point the description's DUPLICATE DETECTION use case at `similarTo` when the option is on. Add `findPreviousQuestions.similarTo.test.ts` using the canonical trivia data-layer fake, covering an earlier-season match with `seasons` ignored, a staged row in another game, and an image+boolean claim match. Verify: `npm run test:related -- src/plugins/trivia/tools/questions/findPreviousQuestions.ts`.
- [x] 2.3 Surface `notDuplicateOf` in `toSearchResult` and add `notDuplicateOf?: { id: string; reason: string }[]` to `TriviaQuestion` (`core/types.ts`; `TriviaQuestionBase` derives from it), with a test in the same file. Verify: as 2.2.
- [x] 2.4 In `index.ts`, build the group instance with `similaritySearch: true` and register it on `[rounds, play, management]`. Leave the inline instance unchanged. Update `getTriviaManagementDescription` to name the tool (done with 4.2, same file). Assert the management registration returns no cheating-check rules. Verify: the plugin's registration test plus `npx vitest run src/tools/servedToolSchemas.integration.test.ts`; the inline budget is unchanged.

## 3. save_question duplicate gate

- [x] 3.1 Add `notDuplicateOf` (`id` non-empty; `reason` trimmed, 1–300 chars; max 10) to the shared save schema in `answerTypes/saveSchema.ts`.
- [x] 3.2 In `saveQuestion.ts`, after `composeSavedQuestion` succeeds, run the gate:
  - skip it when the record is not a similarity subject;
  - load candidates with `loadSimilarityCandidates`;
  - a near-identical match rejects with the earlier question named, and is never overridden;
  - unacknowledged similar matches refuse with a `similar_questions` JSON payload and an instruction;
  - when every similar id is acknowledged, save with only the `notDuplicateOf` entries that match a similar id.

  Add `saveQuestion.duplicates.test.ts` covering:
  - the near-identical reject, including when `notDuplicateOf` names it;
  - a similar refusal with nothing written;
  - a full acknowledgement saved with reasons;
  - an acknowledgement naming an unflagged id, not stored;
  - a partial acknowledgement refused, listing the missing id;
  - a blank reason failing validation;
  - a match in another game and in another season;
  - a templated image question skipped, and a text draft not compared with a templated image row;
  - a numeric-answer pair not refused.

  The handling cases mock `findSimilarQuestions` (`saveQuestion.duplicates.test.ts`); the real-scoring cases (sheep refused then acknowledged, near-identical fishing, another game, numeric pair) are in `saveQuestion.duplicates.integration.test.ts`. Verify: `npm run test:related -- src/plugins/trivia/tools/questions/saveQuestion.ts`.
- [x] 3.3 Update `save_question`'s description to state that the gate exists and how to respond to a refusal. Verify: the description assertion in `saveQuestion.duplicates.test.ts`.

## 4. Generation prompts

- [x] 4.1 Rewrite `DUPLICATE_CHECK_GATE` in `prompts/scheduledPrompts.ts`:
  - `similarTo` with the exact draft, before each save, once per slot;
  - re-check after any change to the draft;
  - no `games`/`seasons`;
  - judge by question and fact, not by answer alone;
  - familiar riddles and puzzles recur;
  - a save refusal is a duplicate hit;
  - `notDuplicateOf` only for questions read and judged different.

  Align the cross-game paragraph, the topical event step (dropping event keywords, keeping "same event = duplicate") and the image+boolean dual check (`similarTo` on the claim text). Update the prompt tests to assert every scenario in the `trivia-scheduled-prompts` and `trivia-question-posting` deltas, including the gate appearing in SEND, PREP and POST, and remove the keyword-recipe assertions. Verify: `npm run test:related -- src/plugins/trivia/prompts/scheduledPrompts.ts`.
- [x] 4.2 In the replace flow of `TRIVIA_GAMES_ADMIN_INSTRUCTION` (`prompts/triviaCheckInstruction.ts`, "Admin: replaying a bad question"), add one sentence: before `save_question`, check the replacement with `find_previous_questions({ similarTo })`, and treat a `save_question` similarity refusal as a duplicate. Do not touch `TRIVIA_CHECK_INSTRUCTION` or `DUPLICATE_INQUIRY_GUIDANCE`. Verify: that file's tests, plus an assertion for the new sentence.

## 5. Docs and validation

- [x] 5.1 Update the trivia sections of `CLAUDE.md` with a short paragraph on duplicate detection: what `similarTo` does, the `save_question` gate, and `notDuplicateOf`.
- [x] 5.2 Run `npm run check` (all type-checks, lint, format, full suite including the plugin boundary guard and served-schemas test). Verify: exit 0.
- [x] 5.3 Run `openspec validate trivia-duplicate-detection --strict`. Verify: valid.

## Workflow follow-up

- Archive with `/opsx:archive` in the same commit as the implementation.
- Deploy after the coordinator's clear. Then confirm the next `:prep` fire's session calls `find_previous_questions` with `similarTo` once per slot.
