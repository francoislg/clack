## 1. Contest guidance

- [x] 1.1 Add a `CONTEST_GUIDANCE` constant in `src/plugins/trivia/prompts/triviaCheckInstruction.ts` covering the six points of the `trivia-verdict-contests` requirement (one verdict not the only one; re-check against the question, every clue under `evaluate`; use stored `judgeReason`/`judgeExplanation`, never invent grounds; concede plainly, explain once; offer `override_answer` / `settle_question` when available, else point to an admin; never apply without confirmation)
- [x] 1.2 Embed `CONTEST_GUIDANCE` in `BASE_TRIVIA_CHECK_INSTRUCTION` under its own heading, stating that contesting a revealed verdict is never cheating
- [x] 1.3 Embed `CONTEST_GUIDANCE` in `PENDING_QUESTION_CREATION_CONTEXT`, and reword the closing "once REVEALED, stop providing answer-related help" line so it stops only clarification help and leaves contests to the guidance
- [x] 1.4 Extend `triviaCheckInstruction.test.ts`: both texts contain `CONTEST_GUIDANCE` verbatim; the thread context no longer forbids all answer-related help after the reveal

## 2. Judge explanation

- [x] 2.1 In `src/plugins/trivia/freeform/judge.ts`, add `explanation?: string` to `JudgeVerdict`, require a one-sentence `explanation` (≤200 chars) in both `OUTPUT_RULES` and `EVALUATE_OUTPUT_RULES`, and parse it leniently (non-empty string kept and truncated to 200; missing or invalid ignored, never a retry); exact-match short-circuit stays explanation-free
- [x] 2.2 Extend `judge.test.ts`: explanation parsed, truncated at 200 characters, missing / empty / non-string tolerated without a retry, both output rules ask for it, exact match has none
- [x] 2.3 Add `judgeExplanation?: string` next to `judgeReason` on the answer row, team slot and `originalVerdict` types (`src/plugins/trivia/core/types.ts`; `AnswerPatch` in `answering/types.ts` derives from `SubmittedAnswer` and inherits it), and carry it through the `byTeam` slot projection and patch merge (`answering/byTeam.ts`) the way `judgeReason` is carried. The `answers.json` / `team-answers.json` shape gates in `core/dataLayer.ts` already pass unmodeled fields through, so they need no edit
- [x] 2.4 In `src/plugins/trivia/answerTypes/freeform.ts`, write `judgeExplanation: verdict.explanation` with every verdict (undefined clears a stale value); confirm the reveal payload's voter entries do not carry it
- [x] 2.5 Unit tests for 2.3–2.4: in `answerTypes/freeform.test.ts`, the freeform handler passes the explanation to `applyVerdict` and a re-judge with none clears it; in `answering/byTeam.test.ts` (next to its `judgeReason` projection tests), the slot persists and projects it

## 3. Override and history

- [x] 3.1 In `src/plugins/trivia/tools/reveal/overrideAnswer.ts`, capture `judgeExplanation` into `originalVerdict` on the first override, remove it from the overridden row, and restore it on `restore` (individual rows and team slots)
- [x] 3.2 Extend `overrideAnswer.test.ts` with the capture/clear and restore scenarios from the `trivia-reveal-processor` delta
- [x] 3.3 In `src/plugins/trivia/answerTypes/freeform.ts`, copy `judgeExplanation` onto each response entry in `buildHistoryResult` (next to the `judgeReason` copy) and add it to `historyResultShapeDescription`
- [x] 3.4 In `src/plugins/trivia/tools/questions/getQuestionHistory.ts`, copy `judgeExplanation` next to `judgeReason` in the `teamAnswers` block and mention it in the tool description
- [x] 3.6 In `src/plugins/trivia/tools/reveal/settleQuestion.ts`, `clearVerdicts` clears `judgeReason` and `judgeExplanation` with `correct`, and the tool picks its answering strategy from the question's stamp (`selectAnsweringStrategy`) so a `byTeam` question's team slots are cleared too; tests in `settleQuestion.test.ts`
- [x] 3.5 Tests: the freeform handler's `buildHistoryResult` returns the explanation when present and omits it otherwise; `getQuestionHistory.test.ts` covers the `teamAnswers` copy

## 4. Verification

- [x] 4.1 Run `npx tsc --noEmit`, `npx oxlint` and `npx oxfmt --check` on the changed files, and `npm test`
- [x] 4.2 Run `openspec validate trivia-contest-review --strict`
- [ ] 4.3 After deploy, replay a contest in a test thread (via the coordinator): an admin contest of a rejected `evaluate` answer that fits every clue gets conceded and an override offered; a member contest of the same gets "you're right, an admin can override"; repeating a weak contest gets no long re-argument; a contest on a row judged before this change (no `judgeExplanation`) is answered from the question and key without invented grounds
