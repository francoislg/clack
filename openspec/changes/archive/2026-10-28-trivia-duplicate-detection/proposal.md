# Proposal

## Why

Trivia repeats questions more and more often. On 2026-10-28 the `trivia-clack` prep fire staged three riddles that had all been posted earlier in the same season (Oct 7, 9 and 14). Duplicate detection relies on Claude guessing the keywords an earlier question used and on Claude choosing to run the check at all. That day it searched for riddles it later dropped, then saved three it never searched for. Nothing in `save_question` stops a repeat.

## What Changes

- `find_previous_questions` gains a `similarTo` mode. Claude passes its draft (statement, plus the answer when there is one) and gets back earlier questions ranked by similarity. Each row carries a score and the reason it matched (shared terms, same answer). This mode always scans every game and every season: it ignores `games`, `seasons`, `categories`, `keywords` and `posted`, and says so in its result. The mode is served on the `trivia:rounds`, `trivia:play` and `trivia:management` instances, not on the inline cheating-check instance.
- `save_question` runs the same similarity check against every earlier question, staged or posted, in every game and season, before it writes:
  - **Near-identical** statement: rejected, and the earlier question is named. No override.
  - **Similar** (high shared-term overlap, or the same non-numeric answer): refused, with the similar questions listed. Claude either writes a different question or saves again with `notDuplicateOf: [{ id, reason }]` covering every listed question. The acknowledgement is stored on the record.
  - A numeric answer ("9", "12") never counts as a same-answer signal; those questions are compared on their statements only.
  - Image questions with a templated prompt ("Which … is shown?", the choice and freeform image paths) skip the statement check on both sides, because those prompts would match each other; they keep `find_previous_subjects`. Image+boolean claims are compared like text questions.
- `find_previous_questions` is also registered on `trivia:management`, so the admin replace flow (`get_ideas` → `save_question`) can run the same check.
- The DUPLICATE CHECK GATE in the generation prompts (SEND, PREP, POST inline fallback, and the topical and image+boolean variants) is rewritten. Claude calls `find_previous_questions` with `similarTo` and the exact draft it is about to save, once per slot, and checks again whenever the draft changes. It never scopes the check by season or game. A `save_question` similarity refusal is handled as a duplicate hit.

## Capabilities

### New Capabilities

- `trivia-duplicate-detection`: question similarity scoring, the `similarTo` search mode, and the `save_question` duplicate gate with its `notDuplicateOf` acknowledgement.

### Modified Capabilities

- `trivia-scheduled-prompts`: the question-posting prompt's duplicate-check step uses `similarTo` on the final draft instead of a keyword recipe, in every prompt and path.
- `trivia-management-tools`: `find_previous_questions` is also registered on `trivia:management`, for the admin replace flow.
- `trivia-question-posting`: the image+boolean dual check runs the claim text through `similarTo`.
- `trivia-question-search`: the lean (no cheating-check rules) registrations include `trivia:management`, and only the group registrations accept `similarTo`.

## Impact

- `src/plugins/trivia/domain/` gains a pure similarity module (tokenizing, scoring, classification).
- `AnswerTypeHandler` gains a `similarityAnswer(question)` member and a `templatedImagePrompt` flag. Boolean, choice and freeform handlers implement both, so no consumer branches on `answersFormat`.
- `src/plugins/trivia/tools/questions/findPreviousQuestions.ts`, `saveQuestion.ts`, the question record type and its permissive parser (`notDuplicateOf`), `prompts/scheduledPrompts.ts`, and `index.ts` (which instances serve `similarTo`).
- Admin flows that replace a question (`get_ideas` → `save_question`) go through the same gate.
- Every `save_question` call loads every game's `questions.json`. That is a few hundred rows per game today, which is negligible.
- No config, migration, Slack scope or i18n change: every new string is Claude-facing.
