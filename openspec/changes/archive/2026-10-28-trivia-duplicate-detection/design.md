# Design

## Context

- `find_previous_questions` (`tools/questions/findPreviousQuestions.ts`) matches lowercased keyword substrings against a haystack: the statement, image media text, and the handler's `keywordHaystack` (choice options, freeform answer fields). Duplicate detection only works when Claude picks the right keywords, and nothing checks that it ran.
- The tool is built twice in `index.ts`: inline (with `CHEATING_CHECK_RULES` appended to results), and one shared instance registered on `trivia:rounds` + `trivia:play`. `save_question` is shared by `trivia:rounds` and `trivia:management`.
- `save_question` composes the full record through `questionTypeHandler.composeSavedQuestion(handler, …)` and then calls `scoped.saveQuestion`. It never reads other questions.
- `questions.json` rows are read raw (the loader validates only `id`), so a new optional field needs a type change and no parser change.
- The 2026-10-28 pairs are the reference fixtures: sheep (reworded, numeric answer `9`), fishing (reworded, phrase answer), future (reworded, word answer).

## Goals / Non-Goals

**Goals:**
- Claude retrieves likely repeats from its draft, without choosing keywords.
- `save_question` refuses a repeat even when Claude skipped the check.
- Season and game filters can't narrow a duplicate check.

**Non-Goals:**
- Semantic similarity (embeddings or a model call). Lexical overlap plus the answer catches the observed repeats. A riddle reworded with no shared terms and a different answer stays a prompt-level concern.
- Changing image dedup (`find_previous_subjects`), or the keyword mode's behavior for its other uses (staged pool, batch lookups, cheating check).
- Backfilling or flagging repeats already stored.

## Decisions

### Pure similarity module in `domain/questionSimilarity.ts`

It holds `similarityTerms(text)`, `isNumericAnswer(text)`, `scoreSimilarity(draft, candidate)` and `classifySimilarity(score)`, plus `findSimilarQuestions(draft, candidates, opts)`, which ranks and filters. It has no I/O and is unit-tested on the fixture pairs.

The I/O side lives in one helper, `tools/questions/similarQuestions.ts`: `loadSimilarityCandidates(data, games)` loads every game's questions, tags each with its game, and drops rows that are not similarity subjects (see below). Both the tool and `save_question` call it and then `findSimilarQuestions`, so the two can't disagree.

A question is a similarity subject unless it is image-medium and its handler's `templatedImagePrompt` is true. The rule applies to drafts and candidates alike.

- **Terms:** NFKD-normalize, strip diacritics, lowercase, split on non-alphanumerics, drop a fixed English stop-word list and single letters, strip a trailing plural `s` from words longer than 3 letters, keep numbers, dedupe. Each distinct emoji in the statement is also a term, so emoji puzzles that share a text template differ by their emoji.
- **Common terms:** a term found in at least `max(10, 1.5%)` of the candidate questions is a framing phrase ("Pop quiz, class!", "Say these two emojis out loud…"), not a subject. `findSimilarQuestions` computes this set from the pool it scores and leaves those terms out of the distinctive terms.
- **Score:** `shared` = the intersection of the two distinctive-term sets; `overlap = |shared| / min(|A|, |B|)`; `jaccard = |shared| / |A ∪ B|`; `textJaccard` = jaccard over the full term sets; `sameAnswer` = any normalized answer form (terms joined) of the draft equals one of the candidate's, with numeric answers excluded on either side.
- **Classes** (named constants):
  - `nearIdentical`: `textJaccard ≥ 0.9` with at least 4 full terms on each side;
  - `similar`: `overlap ≥ 0.65` with at least 3 shared terms, OR `sameAnswer` with at least 2 shared terms;
  - `listed` (search only): `overlap ≥ 0.3` OR `sameAnswer`.
- **Tuning** (task 1.3, a read-only snapshot of the 633 production candidates on 2026-10-28):
  - The first thresholds flagged 357 pairs `similar` and 15 `nearIdentical`. The noise was template framing, plus emoji puzzles whose text matched word for word.
  - Emoji terms, common-term filtering, single-letter removal and the 0.65 overlap bring this to 14 `similar` pairs and no `nearIdentical`. The remaining pairs are mostly real near-repeats (a Quebec legend asked twice, a volcano eruption asked twice) or shared-answer predictions.
  - All four target pairs stay `similar`: the 2026-10-28 sheep, fishing and future riddles, and the Oct 2/5 head-over-heels puzzle.

  Requiring shared terms alongside `sameAnswer` keeps "France" or "Jupiter" questions from flagging every other question with that answer.
- **Alternative considered:** character n-gram or edit distance. These are worse on reworded riddles (the word order changes) and harder to explain to Claude than "shared terms".

### `similarityAnswer` on `AnswerTypeHandler`

`similarityAnswer(question): string[]` returns the answer forms to compare:
- boolean: `[]`;
- choice: `[choices[correctIndex]]` when the key exists;
- freeform: `expectedAnswer` plus `acceptableAnswers` when the key exists.

An unsettled prediction has no key, so it returns `[]` through `hasAnswerKey`. Consumers never branch on `answersFormat`.

For freeform, the list is `keywordHaystack`'s answer fields minus `gradingNotes` (a sentence about acceptance, not an answer form). The freeform implementation builds both from one private list of answer forms, so the two can't drift. For choice, the two differ on purpose: `keywordHaystack` searches every option, while `similarityAnswer` returns only the correct one.

`templatedImagePrompt: boolean` is a second handler member. It is `false` for boolean, whose image prompt is a real claim, and `true` for choice and freeform, whose image prompts are templates ("Which landmark is shown?"). Numeric detection is format-agnostic text logic, so it lives in the domain module.

The draft side of `save_question` uses the composed record, so the same handler call serves both sides. For the tool's `similarTo.answer`, the draft's answer is one free-text string compared as a single form.

### `similarTo` on the tool, served on group instances only

`createFindPreviousQuestionsTool` gains an option `similaritySearch: boolean`. The `trivia:rounds`/`trivia:play` instance and the management path set it; the inline cheating-check instance doesn't, which keeps the inline schema bytes unchanged.

In `similarTo` mode the handler:
- loads candidates with `loadSimilarityCandidates` (every game, templated image rows dropped);
- ranks with `findSimilarQuestions`;
- returns `{ questions, count, scope: "every game and season", ignoredFilters? }`.

Each row is the normal `toSearchResult` projection plus `similarity: { score, class, sharedTerms, sameAnswer }`, so no answer key is added. `recentBatchFromNow` alongside `similarTo` is an error; the other filters are ignored and named.

`trivia:management` doesn't serve `find_previous_questions` today, yet its admin replace flow (`get_ideas` → `save_question`) generates questions. The shared group instance is therefore registered on `[rounds, play, management]`.

### The gate in `save_question`

The gate runs after `composeSavedQuestion` succeeds and before `scoped.saveQuestion`:
1. Skip it when the composed record is not a similarity subject (templated image prompt).
2. `loadSimilarityCandidates(data, getGamesFn())`.
3. `findSimilarQuestions(record, candidates)`.
4. Any `nearIdentical` → `errorResult` naming the earlier question (id, game, statement). `notDuplicateOf` is not consulted.
5. The 10 strongest `similar` matches are listed (10 is also `notDuplicateOf`'s cap, so a full acknowledgement always fits). Any listed id not in `args.notDuplicateOf` → `errorResult` with a JSON payload `{ error: "similar_questions", similar: [...], instruction }`, where the instruction says to write a different question or re-save with `notDuplicateOf` covering every listed id.
6. Otherwise save, stamping `notDuplicateOf` (only the entries matching a `similar` id, trimmed) on the record.

`notDuplicateOf` is a schema field `z.array(z.object({ id: z.string().min(1), reason: z.string().trim().min(1).max(300) })).max(10).optional()`, added to the save schema in `answerTypes/saveSchema.ts` beside the other shared fields. `TriviaQuestionBase` gains `notDuplicateOf?: { id: string; reason: string }[]`, and `toSearchResult` surfaces it.

The comparison runs against the composed record, so the draft's statement and answer forms are exactly what will be stored.

### Prompt

`DUPLICATE_CHECK_GATE` in `scheduledPrompts.ts` is rewritten:
- call `find_previous_questions({ similarTo: { statement, answer } })` with the exact draft, before each save, once per slot;
- re-check after any change to the draft;
- no `games`/`seasons` filter;
- judge each row by question and fact, not by answer alone;
- well-known riddles and puzzles recur;
- a `save_question` similarity refusal is a duplicate hit, and `notDuplicateOf` is only for questions read and judged different.

The cross-game paragraph (around line 517), the topical event-keyword step and the image+boolean dual check point at the same gate; the topical step keeps its "same event = duplicate" rule. The `find_previous_questions` description's DUPLICATE DETECTION use case points at `similarTo` instead of keywords. The admin replace flow in `TRIVIA_GAMES_ADMIN_INSTRUCTION` gains one sentence: check the replacement with `similarTo` before `save_question`, and treat a similarity refusal as a duplicate. `TRIVIA_CHECK_INSTRUCTION` and `DUPLICATE_INQUIRY_GUIDANCE` keep keyword mode. The staged-pool `find_previous_questions` calls (`seasons: ["current"], posted: false`) are unrelated to dedup and stay.

## Risks / Trade-offs

- **False positives in templated categories** (e.g. "country that is a primary producer of X"): these share most terms. Mitigation: the threshold tuning in task 1.3 runs over the production snapshot and lists every flagged pair, and `notDuplicateOf` is the escape hatch. A legitimate template question that is refused costs one extra call.
- **Two refusals in a row** (Claude re-drafts, and the new draft is also similar) cost tokens, not correctness.
- **Concurrent saves can race.** Two `save_question` calls that read before either writes won't see each other's draft. This is accepted: one prep or question session saves its slots one after another, and games fire on separate schedules. The prompt-level check and the next day's gate still apply.
- **Every save loads every game's file.** That is a few hundred rows; it matters only if games grow by orders of magnitude.
- **French-language games:** the stop-word list is English, so French questions get weaker filtering (more shared function words). The `overlap` thresholds still need 3 shared terms. A French stop-word list is a follow-up if a French game shows false positives.
