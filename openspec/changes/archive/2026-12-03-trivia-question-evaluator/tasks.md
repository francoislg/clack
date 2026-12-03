# Tasks

## 1. Record and config shape

- [x] 1.1 Add optional `subject` and `evaluation` (status, model, duplicate verdicts, blind/audience shares, thresholds, subject match) to `TriviaQuestion` and its permissive zod schema in `core/types.ts`; verify with a unit test that a legacy row without them loads unchanged and a row with them round-trips
- [x] 1.2 Add `subjectSpacing: { window: number }` (integer ≥ 0, default 30) to the game and workspace config types and zod parsers (`core/configTypes.ts`, `core/configParsers/`), accepted by `upsert_game` and `set_workspace_config` and shown by `list_games`; verify with parser and tool tests (game wins over workspace, default 30, `-1` rejected)

## 2. Similarity candidates

- [x] 2.1 Add a candidate-gathering function in `tools/questions/similarQuestions.ts` that returns near-identical matches separately plus every `similar` and `listed` match, capped at the 20 strongest (similar before listed, then score); verify with unit tests for the cap (25 in, 20 out), ordering, and a same-answer pair with fewer than 2 shared terms being included

## 3. Evaluator module (`src/plugins/trivia/evaluation/`)

- [x] 3.1 Add `thresholds.ts`: chance per option count, tell limit (chance + 0.2), doubt ceiling `c + k(1−c)` with k 0.85/0.6/0.3 and Medium when no bucket; verify with unit tests for boolean Hard 0.65, four-option Hard 0.475, Easy boolean 0.925, no-bucket boolean 0.8
- [x] 3.2 Add `evaluationInput(question)` to the answer-handler interface and implement it in `choice`, `boolean`, `freeform` (options / claim / none; `none` for an unsettled prediction); verify in `choice.test.ts`, `boolean.test.ts` and `freeform.test.ts`
- [x] 3.3 Add `prompt.ts` building two prompts: the vote prompt (category, statement, unmarked options or claim only) and the neighbour prompt (draft with its answers, candidates with answers, `notDuplicateOf` arguments, recent subjects); verify with unit tests asserting the vote prompt holds no answer, candidate or subject and the neighbour prompt holds the candidates' answers
- [x] 3.4 Add `parse.ts`: zod schemas for the vote JSON (blind, audience, with share normalization) and the neighbour JSON (duplicates, subject, sameSubjectAs); verify with unit tests for valid output, fences/prose rejection and share lists of the wrong length
- [x] 3.5 Add `evaluate.ts`: runs the neighbour call and, for keyed choice/boolean, the vote call concurrently via `askClaude` (Sonnet-tier constant), each with up to 3 attempts; returns verdicts plus the computed tell/doubt/duplicate/subject results, or `unavailable`; verify with unit tests mocking `askClaude` (retry on bad JSON, unavailable after 3 failures, check results computed against thresholds)

## 4. save_question integration

- [x] 4.1 Add a recent-subjects loader: the game's last `subjectSpacing.window` questions by `createdAt` (invalidated included) with their ids and subjects, empty when the window is 0; verify with unit tests for the window edge (30 in, 31 out), an invalidated question counted, and window 0
- [x] 4.2 Pass `askClaude` into `createSaveQuestionTool` (`index.ts`) and run the evaluator after shape/bounds/near-identical checks with the 2.1 candidates and the 4.1 recent subjects: refuse on duplicate verdict, tell, doubt or subject match with one English error listing every failed check, its numbers, reason and fix; store `subject`, `evaluation` and the acknowledgements naming a judged candidate; verify with `saveQuestion.evaluation.test.ts` covering each refusal, a combined refusal, a pass, near-identical refusal not calling the evaluator, the prediction/freeform skips, and a replacement-path call
- [x] 4.3 Implement the fallback: when the evaluator is unavailable, run the word-match `similar` + `notDuplicateOf` rules, skip other checks, write `evaluation.status: "unavailable"` and log a warning; verify with a test
- [x] 4.4 Update the `save_question` DESCRIPTION's DUPLICATE GATE section to describe the evaluator checks, refusal shapes and that `notDuplicateOf` is an argument, not an override; update `saveQuestion.duplicates.test.ts` / `saveQuestion.duplicates.integration.test.ts` to the new acknowledgement behavior and verify they pass

## 5. get_ideas and prompts

- [x] 5.1 Return `recentSubjects` from `get_ideas` (distinct, most recent first, omitted when empty or window 0) using the 4.1 loader, and document it in the get_ideas description; verify with `getIdeas.subjects.test.ts`
- [x] 5.2 In `prompts/scheduledPrompts.ts`: rewrite the shared DUPLICATE_CHECK_GATE so the evaluator's verdict decides a similar match and `notDuplicateOf` is only an argument to it; add one shared EVALUATOR REFUSAL rule (avoid `recentSubjects`; on a refusal fix the draft and save again; re-roll from `get_ideas` after 2 refused drafts) that the boolean, choice and freeform path bodies all invoke; make the choice DISTRACTOR PLAUSIBILITY GATE rate options as a set (statement + every option, annotations that encode the tested property count against it); verify with assertions in `scheduledPrompts.test.ts`, and `scheduledPrompts.choice.test.ts`
- [x] 5.3 Update the replacement and top-up flows in `prompts/triviaCheckInstruction.ts` to treat evaluator refusals like duplicate refusals, avoid `recentSubjects`, and re-roll after 2 refused drafts; verify with `triviaCheckInstruction.test.ts`
- [x] 5.4 Document the evaluator (checks, thresholds, `subjectSpacing`, fallback) in `docs/trivia.md`; verify the doc names every check and the config key

## 6. Integration

- [x] 6.1 Add `saveQuestion.evaluation.integration.test.ts` driving `save_question` through the canonical fake SDK with a programmed `askClaude`: a San Marino-style tell is refused, a reworded riddle with the same answer is refused as a duplicate, a same-answer unrelated question is saved with its stored evaluation
- [x] 6.2 Run `npm run check` and verify it passes (served-schema and inline-budget tests included)
- [x] 6.3 Run `openspec validate trivia-question-evaluator --strict` and verify it passes
