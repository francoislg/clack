# Design

## Context

`save_question` (`src/plugins/trivia/tools/questions/saveQuestion.ts`) validates shape through the answer handler (`composeStatic` / `settleOutcome`), then runs `checkDuplicates`: a word-overlap score (`domain/questionSimilarity.ts`) that refuses near-identical text outright and refuses `similar` matches until `notDuplicateOf` acknowledges them. `listed` matches, including same-answer pairs with fewer than two shared terms, are never refused.

All the quality judgment (plausibility, tell, difficulty, semantic duplicates) lives in the cron prompt (`prompts/scheduledPrompts.ts`), which only the send/prep/post crons load. The admin flows that replace or top up a question (`prompts/triviaCheckInstruction.ts`) only say "get_ideas → save_question".

Trivia already calls a separate model for freeform judging (`freeform/judge.ts` through `sdk.askClaude`, Haiku by default, Sonnet for `evaluate`), with retries and strict-JSON parsing. The tool factory `createSaveQuestionTool(data, …)` takes no SDK handle today.

## Goals / Non-Goals

**Goals:**
- At most two concurrent evaluator calls per save (vote, neighbour) cover the duplicate verdicts, the tell and doubt predictions and the subject.
- Every check runs in code, so no generation path can skip it.
- Answer-format specifics stay in the answer handlers.

**Non-Goals:**
- Replacing Claude's own 1–10 difficulty rating (DIFFICULTY GATE). The doubt check sits on top of it; replacing it can follow once evaluations have accumulated.
- Semantic answer matching beyond normalization (Bombay/Mumbai). Candidates still come from word matching.
- Backfilling `subject` on existing questions. The saturation window fills as new questions are saved.
- Evaluating questions edited later through `override_question`.

## Decisions

### D1. Two evaluator calls, structured JSON out

The duplicate judgment needs answers: the draft's and the candidates'. Candidates are partly picked by same answer, so a candidate's answer names the draft's correct option. Any model that predicts votes must see none of that, so the evaluator is two calls run concurrently:

- **Vote call** (choice/boolean with a key only): category, statement, unmarked options or the claim. Returns `{ "blind": { "shares", "reason" }, "audience": { "shares", "reason" } }`.
- **Neighbour call** (every question): the draft with its answer, the candidates (statement + answers), Claude's `notDuplicateOf` arguments and the game's recent subjects. Returns `{ "duplicates": [{ "id", "verdict", "reason" }], "subject", "sameSubjectAs": [ids] }`.

`shares` is one number per option (choice) or `[P(true), P(false)]` (boolean). Code normalizes them to sum 1 and reads the correct option's share.

Alternatives: one call covering everything (cheaper, but its vote predictions see the answer); asking the model for pass/fail directly (the thresholds would live in prose and drift; numbers let code apply them and store them for tuning).

### D2. Model: Sonnet tier

The checks are judgments about other people's knowledge and subtle wording, where Haiku is weakest. There are at most two calls per save, not per player answer, so the cost is small. The model id is a constant next to the judge's (`EVALUATE_JUDGE_MODEL` precedent). Making it configurable is deferred.

### D3. Thresholds are constants in code, not config

Tell margin 0.2 over chance. Doubt ceiling `c + k(1−c)` with k = 0.85 / 0.6 / 0.3 for Easy / Medium / Hard. They live in `evaluation/thresholds.ts` and are stored on each evaluation, so they can be tuned from real data without a config surface. The bucket comes from `suggestedDifficulty` (server-rolled by `get_ideas`), not the self-rated `difficulty`.

### D4. Handler-owned evaluator inputs

Each answer handler gets `evaluationInput(question)` returning `{ kind: "options", options, correctIndex } | { kind: "claim", isTrue } | { kind: "none" }`. Choice returns options (or `none` when no key yet: prediction), boolean returns claim (or `none` for an unsettled prediction), freeform returns `none`. `save_question` branches on `kind`, never on `answersFormat`.

### D5. Candidate gathering reuses the similarity score

`checkDuplicates` changes from "refuse similar / ignore listed" to "collect near-identical (refuse, unchanged) + every `similar` and `listed` match". It is capped at the 20 strongest by class, then score. Same-answer matches always reach at least `listed`. Answer forms already drop articles (stop words) and a trailing plural "s" (`similarityTerms`), so `Eggs` and `An egg` match without new normalization. The candidate list goes to the evaluator. On fallback (D7), the existing `similar` + `notDuplicateOf` path runs unchanged.

### D6. Subject saturation

Recent subjects come from the game's own last `window` questions by `createdAt`, invalidated included (an invalidated question still showed players that subject). The evaluator decides subject equality (`sameSubjectAs`), not string equality, so "Team Cherry" and "Hollow Knight" can be judged the same subject. Code refuses when `sameSubjectAs` is non-empty. `subjectSpacing: { window }` is a game + workspace knob parsed with zod, like `allTimeRow`. It is not a `CascadeAxes` member, because it describes the game's history, not a per-question roll. `get_ideas` lists the distinct recent subjects.

### D7. Failure handling

Each evaluator call is tried up to 3 times (call error or unparseable JSON). When either call exhausts its attempts, the save runs the word-match duplicate rules, skips the other checks, writes `evaluation: { status: "unavailable" }` and logs a warning. A Claude outage must not stop a scheduled round. The stored status makes skipped evaluations easy to find.

### D8. Prompt changes are small

The choice plausibility gate rates options as a set. The shared DUPLICATE CHECK GATE drops the "acknowledge to override" framing. One shared EVALUATOR REFUSAL rule, invoked by the boolean, choice and freeform path bodies and repeated in the replacement and top-up instructions, says to avoid `recentSubjects`, fix and re-save after a refusal, and re-roll after 2 refused drafts. The cron gates stay as drafting aids, because a draft that already passes them costs fewer refused saves.

## Risks / Trade-offs

- [The evaluator's share estimates are noisy] → The thresholds are generous at Easy, and each evaluation stores its numbers and thresholds so they can be tuned from data. Refusal reasons let Claude fix a draft instead of re-rolling.
- [More refusals add generation time and can fail a cron slot] → Claude is limited to 2 refused drafts before a re-roll, and the existing slot retry and flexible underflow apply. A refusal rate that turns out too high is fixed by tuning thresholds, not code.
- [A common answer ("Paris") produces many candidates] → Capped at the 20 strongest. Weaker same-answer rows beyond the cap are not judged.
- [Subject names drift ("Team Cherry" vs "Team Cherry Studios")] → The evaluator sees earlier names and reuses one, and equality is the evaluator's call, not a string compare.
- [Added latency on every save] → The two calls run concurrently, about the time of one reveal judge call. Saves are not user-blocking except in admin replacement turns.

## Migration Plan

New optional record fields (`evaluation`, `subject`) parse permissively, so no migration is needed. `subjectSpacing` defaults to 30 when absent. The deploy is the normal image deploy. To roll back, redeploy the previous image; the extra record fields are ignored by older code because the schema is permissive.

## Open Questions

- Should a predicted correct share well **below** chance (players pulled to a wrong option) also be refused, since it can signal a wrong answer key? This needs data from stored evaluations first.
