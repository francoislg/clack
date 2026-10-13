## MODIFIED Requirements

### Requirement: Freeform Reveal Invokes Per-Answer Judge

`compute_answers` SHALL detect any freeform questions in the batch it is about to process. For each freeform question with at least one pending `SubmittedAnswer` row (`correct === undefined`), the tool SHALL group the pending submissions by normalized answer text and judge EACH distinct answer with its OWN `sdk.askClaude` call — there is no single batched prompt and no echoed per-row key — sharing that verdict across every submission in the group. A distinct answer whose normalized text matches the expected answer SHALL short-circuit to `{ correct: true, reason: "exact-match" }` with no model call. Model calls use a small/fast model (Haiku-class) by default and a Sonnet-class model for questions stamped `judgeLeniency: "evaluate"`. Each call's prompt SHALL include the question's `statement`, `expectedAnswer`, `acceptableAnswers[]` (if any), `gradingNotes` (if any), and the single `answerText` under judgment.

Each call SHALL be instructed to return `{ correct: boolean, reason?: string, explanation: string }`, where `explanation` is one sentence (at most 200 characters) naming the clue, rule, or key match that decided the verdict, for accepted and rejected answers alike. The parser SHALL require `correct` as before; it SHALL keep `explanation` when it is a non-empty string, truncating it to 200 characters, and SHALL treat a missing, empty, or non-string `explanation` as absent without failing the parse or retrying.

For each judged submission the tool SHALL write, through the answering strategy's `applyVerdict` (the answer row, or the team slot under `answeringType: "byTeam"`), `correct`, `judgeReason` (the `reason`), and `judgeExplanation` (the `explanation`). Every judge write SHALL set both reason fields, so a re-judge without a reason or explanation clears a stale one. Per-answer calls MAY run with bounded concurrency. Answer data without `judgeExplanation` SHALL read as before.

When the batch contains no freeform questions, OR when every freeform question in the batch has zero pending rows, NO `sdk.askClaude` call SHALL be made.

#### Scenario: One judge call per distinct pending answer

- **WHEN** `compute_answers` is processing a batch with two freeform questions, each with three pending answers that are all distinct and none an exact match
- **THEN** six `sdk.askClaude` calls are made, one per distinct answer
- **AND** each call's prompt contains exactly that answer's `answerText`
- **AND** each row's `correct` flips from undefined to the judged value

#### Scenario: Identical answers share one call

- **WHEN** three players typed answers that normalize to the same text
- **THEN** one `sdk.askClaude` call judges them and all three rows receive the same verdict, reason and explanation

#### Scenario: Rejected answer is stored with its explanation

- **GIVEN** a freeform question whose judge call returns `{ "correct": false, "reason": "clue-fails", "explanation": "The clue says 'no body', but an elephant has one." }`
- **WHEN** `compute_answers` judges the submission
- **THEN** the row is written with `correct: false`, `judgeReason: "clue-fails"`, and that `judgeExplanation`

#### Scenario: Long explanation is truncated

- **WHEN** a judge call returns an `explanation` of 260 characters
- **THEN** the stored `judgeExplanation` is its first 200 characters

#### Scenario: Missing or invalid explanation does not fail the verdict

- **WHEN** a judge call returns `{ "correct": true }`, or an `explanation` that is an empty string or not a string
- **THEN** the verdict is applied without a retry and the row has no `judgeExplanation`

#### Scenario: Re-judge clears a stale explanation

- **GIVEN** a row with a stored `judgeExplanation`
- **WHEN** a reprocess re-judges it and the new verdict has no explanation
- **THEN** the row no longer carries a `judgeExplanation`

#### Scenario: Exact match carries no explanation

- **WHEN** a pending answer normalizes to the expected answer
- **THEN** no judge call is made for it and the row is written with `judgeReason: "exact-match"` and no `judgeExplanation`

#### Scenario: No freeform in batch — no judge call

- **WHEN** `compute_answers` is processing a batch containing only boolean and choice questions
- **THEN** zero `sdk.askClaude` calls are made
- **AND** the existing reveal flow (reaction fetch → categorize → write `SubmittedAnswer`) runs unchanged

#### Scenario: Freeform question with no submissions

- **WHEN** the batch contains a freeform question that nobody answered
- **THEN** that question contributes no judge calls
- **AND** if all freeform questions in the batch have no submissions, no `sdk.askClaude` call is made
- **AND** the reveal payload for that question reports empty `voters.correct` and `voters.incorrect` lists

#### Scenario: Reveal payload omits the explanation

- **WHEN** `compute_answers` returns the reveal payload for a freeform question whose rows carry explanations
- **THEN** no voter entry in the payload contains `judgeExplanation`

### Requirement: `override_answer` admin tool sets a verdict by hand

The Trivia plugin SHALL expose an `override_answer` MCP tool, gated to the `admin` role and registered always-on (NOT behind the `trivia:management` integration), that sets the correctness verdict on a single retained answer row by hand, or restores a previously-overridden row to its machine verdict.

The tool SHALL accept:

- `game` (string, required) — the game slug; validated against `config.trivia.games[]` per the `trivia-games` capability (unknown → structured "unknown game" error; disabled → structured "game is disabled" error).
- `questionId` (string, required) — the question within the named game whose answer row is being corrected.
- `userId` (string, required) — the Slack user ID whose answer row is being corrected, or a `team:<name>` owner key for a shared-buzzer team slot.
- `correct` (boolean, optional) — the verdict to set; required in **override mode**.
- `reason` (string, optional) — a human-readable explanation, stored as the row's `judgeReason`; required (non-empty) in **override mode**.
- `restore` (boolean, optional) — when `true`, selects **restore mode**.

The two call shapes are mutually exclusive and SHALL be enforced in the handler (a flat input shape cannot express the either-or; the tool description SHALL document both shapes):

- **Override mode** (`restore` not set / falsey): `correct` and a non-empty `reason` are both required; the tool SHALL reject the call with a structured validation error when either is missing.
- **Restore mode** (`restore: true`): `correct`/`reason` are ignored.

The tool SHALL refuse, with a structured error, unless the targeted question has been revealed (`processedAt` is set). A question that has not been revealed has no verdict to override or restore.

When the targeted `(userId, questionId)` answer row does not exist, the tool SHALL return a structured "answer not found" error and mutate nothing.

**Override mode** — on success the tool SHALL, via `updateAnswer`, set the row's `correct` to the requested value, set `judgeReason` to the provided `reason`, and remove `judgeExplanation` (the admin's `reason` is now the row's record). It SHALL capture the pre-override verdict into `originalVerdict` as `{ correct, judgeReason?, judgeExplanation? }` **only when `originalVerdict` is absent** — the first override snapshots the machine's original verdict, and subsequent overrides leave `originalVerdict` untouched so the original judgment is never lost.

**Restore mode** — when the row has no `originalVerdict`, the tool SHALL return a structured "nothing to restore" error and mutate nothing. Otherwise it SHALL, via `updateAnswer`, set `correct`, `judgeReason`, and `judgeExplanation` back to the captured `originalVerdict` values (absent when not captured) and delete `originalVerdict`, so the row re-enters normal reprocess re-derivation.

A `team:<name>` owner key SHALL apply both modes to that team's slot exactly as to an individual row.

In both modes the raw submission (`answer` / `answerIndex` / `answerText`) SHALL NOT be modified.

The tool result SHALL report that the verdict was overridden and SHALL indicate that the already-posted reveal card can be refreshed via the existing reprocess flow (`compute_answers` reprocess → `refresh_question_cards`).

#### Scenario: Overriding a revealed freeform verdict captures the original

- **GIVEN** freeform question `Q1` with `processedAt` set and a retained row `{ userId: "U1", answerText: "Lleida", correct: false, judgeReason: "too-broad", judgeExplanation: "E1" }` (no `originalVerdict`)
- **WHEN** `override_answer({ game: "main", questionId: "Q1", userId: "U1", correct: true, reason: "Accepted — valid alternate spelling" })` is called by an admin
- **THEN** the row becomes `{ correct: true, judgeReason: "Accepted — valid alternate spelling", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }` with no `judgeExplanation`
- **AND** `answerText` is unchanged
- **AND** the result indicates the reveal card can be refreshed via `compute_answers` reprocess → `refresh_question_cards`

#### Scenario: Second override preserves the original machine verdict

- **GIVEN** a row already overridden once: `{ correct: true, judgeReason: "manual A", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }`
- **WHEN** `override_answer({ ..., correct: false, reason: "manual B" })` is called again
- **THEN** the row becomes `{ correct: false, judgeReason: "manual B", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }`
- **AND** `originalVerdict` still holds the machine's original verdict (NOT the intermediate manual value)

#### Scenario: Override refused before reveal

- **GIVEN** freeform question `Q2` with `processedAt` unset and a pending row `{ userId: "U1", answerText: "...", correct: undefined }`
- **WHEN** `override_answer({ game: "main", questionId: "Q2", userId: "U1", correct: true })` is called
- **THEN** the tool returns a structured "question has not been revealed yet" error
- **AND** the row is unchanged

#### Scenario: Override of a missing answer row

- **WHEN** `override_answer` is called with a `(userId, questionId)` pair that has no answer row
- **THEN** the tool returns a structured "answer not found" error
- **AND** no row is created or modified

#### Scenario: Restore returns an overridden row to its machine verdict

- **GIVEN** an overridden row `{ correct: true, judgeReason: "manual", originalVerdict: { correct: false, judgeReason: "too-broad", judgeExplanation: "E1" } }` on a revealed question
- **WHEN** `override_answer({ game: "main", questionId: "Q1", userId: "U1", restore: true })` is called by an admin
- **THEN** the row becomes `{ correct: false, judgeReason: "too-broad", judgeExplanation: "E1" }` with `originalVerdict` deleted
- **AND** `answerText` is unchanged
- **AND** a subsequent reprocess re-derives this row normally (it is no longer locked)

#### Scenario: Team slot override captures and restores the explanation

- **GIVEN** a revealed `byTeam` question whose slot for team `red` is `{ correct: false, judgeReason: "clue-fails", judgeExplanation: "E2" }`
- **WHEN** `override_answer` is called with `userId: "team:red"`, `correct: true`, and a reason, then again with `restore: true`
- **THEN** after the override the slot has no `judgeExplanation` and its `originalVerdict` carries `judgeExplanation: "E2"`
- **AND** after the restore the slot is `{ correct: false, judgeReason: "clue-fails", judgeExplanation: "E2" }` with no `originalVerdict`

#### Scenario: Restore with nothing to restore is rejected

- **GIVEN** a row that has never been overridden (no `originalVerdict`)
- **WHEN** `override_answer({ ..., restore: true })` is called
- **THEN** the tool returns a structured "nothing to restore" error
- **AND** the row is unchanged

#### Scenario: Override mode requires correct and reason

- **WHEN** `override_answer` is called without `restore` and missing `correct` or `reason` (or an empty `reason`)
- **THEN** the call is rejected with a structured validation error
- **AND** no answer row is modified

#### Scenario: Tool is admin-gated and always-on

- **WHEN** the trivia plugin loads
- **THEN** `override_answer` is registered with role `admin`
- **AND** it is NOT registered behind the `trivia:management` integration (it appears in an admin session's catalog without `attach_integration`)
- **AND** a session whose user role is below `admin` does not see the tool in its MCP catalog
