# Proposal

## Why

Trivia questions get through `save_question` with flaws nothing checks:

- **Choices that give the answer away.** "What country has the same name as its capital?" listed `San Marino (San Marino)` among `Mexico (Mexico City)` and the like.
- **True/false statements whose phrasing reveals the truth.** "X recently announced Y", lifted from a headline, reads as true.
- **Hard questions with no real doubt.** The rating of how plausible each option is comes from Claude, who wrote the question and knows the answer.
- **Reworded duplicates.** These get through most often on replacements, which never see the scheduled prompts' duplicate-judgment step. The similarity check only compares words, and drops same-answer hints it does not refuse.
- **The same subject in question after question.** One gaming game keeps coming back to the same studio through different facts.

Each of these is a judgment Claude currently makes about its own draft. They need an independent check that runs on every path that saves a question.

## What Changes

- `save_question` runs a **question evaluator** before anything is written: a separate model, whose vote predictions never see the answer (a vote call that sees only the question, and a duplicate-and-subject call that sees the answers). It covers every path that saves a question: scheduled posts, prep, replacements, top-ups and other on-demand questions.
- **Duplicate layers**: code finds the earlier questions that might match: near-identical text, shared statement terms, the same normalized answer, or the same subject. None are dropped. The evaluator judges each one as `duplicate`, `same-subject` or `unrelated`. A `duplicate` verdict refuses the save. **BREAKING (tool behavior):** `notDuplicateOf` no longer saves a question by itself. It is passed to the evaluator as Claude's argument, and the evaluator's verdict decides.
- **Tell check** (choice and boolean, any difficulty): the evaluator predicts how a player with no knowledge of the topic would vote, reading only the wording. A refusal follows when that vote leans to the correct answer beyond a fixed margin above chance.
- **Doubt check** (choice and boolean, the key known at save time): the evaluator predicts how the game's audience would split. Code compares the share on the correct answer with the ceiling for the question's difficulty bucket. Hard questions must sit close to chance, Easy ones may be lopsided.
- **Subject saturation**: the evaluator names the question's main subject, stored on the record. `get_ideas` returns the game's recent subjects so generation avoids them. `save_question` refuses a subject the game used within its recent window. The window is a game/workspace setting `subjectSpacing`, default the last 30 questions.
- Every evaluation (verdicts, predicted splits, subject, model) is stored on the question for audit. When the evaluator call keeps failing, the save falls back to the word-match duplicate rules and records that it was not evaluated.
- The choice path's plausibility step in the prompt rates the options as a set, from the view of a player who doesn't know the topic, so drafts reach the evaluator in better shape.

## Capabilities

### New Capabilities

- `trivia-question-evaluation`: the save-time evaluator: the model call and its output, the tell and doubt checks with their thresholds, subject naming and saturation, the stored evaluation record, and behavior when the evaluator fails.

### Modified Capabilities

- `trivia-duplicate-detection`: `save_question` sends every earlier question that might match to the evaluator, same-answer and listed matches included, and refuses on a `duplicate` verdict. A `notDuplicateOf` acknowledgement no longer decides a save by itself. Near-identical refusal is unchanged.
- `trivia-choice-questions`: the distractor plausibility gate rates the options as a set, from the view of a player who doesn't know the topic. Its four thresholds stay as they are; scaling with difficulty is the evaluator's doubt check.

## Impact

- `src/plugins/trivia/tools/questions/saveQuestion.ts` (evaluator step, refusals), `similarQuestions.ts` (candidate gathering), a new `src/plugins/trivia/evaluation/` module (prompt, parsing, thresholds), and the answer handlers (`choice`, `boolean`, `freeform`) for the inputs each format gives the evaluator.
- `getIdeas.ts`: `recentSubjects`. The game and workspace config parsers: `subjectSpacing`.
- `save_question` now needs `sdk.askClaude`, so the tool factory takes it, in `src/plugins/trivia/index.ts`.
- The question record (`core/types.ts` and its permissive zod schema) gets the optional fields `evaluation` and `subject`. Existing records load unchanged.
- Prompts: `scheduledPrompts.ts` (shared duplicate gate, a shared evaluator-refusal rule for all three paths, choice plausibility gate) and `triviaCheckInstruction.ts` (replacement and top-up flows handle evaluator refusals).
- Cost: up to two concurrent model calls per save attempt, and at most 2 refused drafts per slot before a re-roll. Latency is added to each save.
