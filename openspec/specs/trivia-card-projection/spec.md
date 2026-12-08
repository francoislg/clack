# trivia-card-projection

## Purpose

The trivia plugin registers an `refresh_question_cards` MCP tool that projects file state onto already-posted question cards by reading current game data (`questions.json`, `answers.json`) and editing each question's original Slack message into its revealed state. The tool is the sole editor of question cards and owns all Slack `chat.update` calls in the reveal flow. It is deterministic, idempotent, and safe to retry or re-run after answer file changes (e.g., re-scoring).

## Requirements

### Requirement: Projection is idempotent and reconciling

`refresh_question_cards` SHALL be safe to call repeatedly: each card SHALL be rebuilt deterministically from the question's stored `postedBlocks` plus the state-appropriate footer derived from current file state, and a re-run after the record or `answers.json` changed SHALL reconcile the card. A `chat.update` failure for one card SHALL be logged, SHALL be reported in `errors`, SHALL NOT abort the rest of the named set, and SHALL leave the run retryable.

#### Scenario: Re-projection after a disclosure re-stamp reconciles the card

- **GIVEN** a card already projected, then the question's disclosure is re-stamped
- **WHEN** `refresh_question_cards` is called again for the question
- **THEN** the card is reconciled to the new state, with no stale blocks accumulated

#### Scenario: Repeated projection converges

- **WHEN** `refresh_question_cards` is called twice in a row with no intervening file change
- **THEN** the second call produces a card identical to the first (rebuilt from `postedBlocks`, not from current Slack state)

#### Scenario: Re-projection after a re-score reconciles the card

- **GIVEN** a card already projected, then `answers.json` is corrected by a re-run of `compute_answers`
- **WHEN** `refresh_question_cards` is called again for the question
- **THEN** the card's results footer reflects the corrected verdicts

#### Scenario: Projection round-trips through invalidate and reopen

- **GIVEN** a live question that is invalidated, repainted, then reopened
- **WHEN** `refresh_question_cards` is called after each mutation
- **THEN** the card converges to the invalidated state after the invalidation and back to its live/locked state after the reopen, with no leftover blocks from the previous state

#### Scenario: One card's chat.update failure does not abort the set

- **GIVEN** three named questions `Q1`, `Q2`, `Q3` where the `chat.update` for `Q2` fails (deleted message or rate limit)
- **WHEN** `refresh_question_cards` runs
- **THEN** `Q1` and `Q3` are still projected
- **AND** the `Q2` failure is logged, `Q2` is listed in `errors` and not in `edited`, the call still returns, and the run remains retryable (a re-run reconciles `Q2`)

#### Scenario: A projection failure is reported in `errors`

- **GIVEN** a named question whose target state cannot be built (e.g. a choice question with an invalid `correctIndex`)
- **WHEN** `refresh_question_cards` runs
- **THEN** no card is edited for it and the result's `errors` contains `{ questionId, error }` for that question

#### Scenario: Repair primitive after partial failure

- **GIVEN** a reveal where `compute_answers` succeeded but the card edits failed midway
- **WHEN** an admin re-runs `refresh_question_cards({ game, questionIds })` with the revealed ids
- **THEN** all named cards are reconciled to current file state without re-scoring

### Requirement: Content-mutating tools surface a uniform repaint hint

Every trivia tool that mutates already-posted question or answer state — `settle_question` (invalidate, re-settle, reopen), `override_answer`, `remove_cheat` — SHALL include in its successful result a `refreshHint` **string** in the literal format `refresh_question_cards(game, questionIds: ["<questionId>"])` for the affected question(s), referencing the question `id`(s) it just acted on. The mutators SHALL NOT call `chat.update` themselves.

#### Scenario: The hint is the single uniform repaint path

- **WHEN** a content-mutating tool succeeds on an already-posted question
- **THEN** its `refreshHint` names the exact repaint call to make next
- **AND** the hint never references a `batchId`
- **AND** following that hint is the single, uniform repaint path (no auto-repaint)

#### Scenario: Re-score mutations order the hint after reprocessing

- **WHEN** a mutation needs a re-score before the card is accurate — `override_answer`, or a `settle_question` re-settle (a corrected `outcome` on an already-keyed, already-revealed question)
- **THEN** the hint follows the tool's documented `compute_answers` reprocess step

#### Scenario: Unrevealed question may omit the hint

- **WHEN** the affected question is NOT yet revealed (e.g. answering a still-pending prediction)
- **THEN** there is no posted card to refresh and the tool MAY omit the hint

#### Scenario: `settle_question` invalidate returns the repaint hint

- **WHEN** `settle_question({ game, questionId: "Q1", invalidate: true, invalidatedReason: "bad" })` succeeds
- **THEN** the result includes a `refreshHint` naming `refresh_question_cards(game, questionIds: ["Q1"])`

#### Scenario: `settle_question` reopen returns the repaint hint

- **WHEN** `settle_question({ game, questionId: "Q1", reopen: true })` succeeds for a question with a posted card
- **THEN** the result includes a `refreshHint` naming `refresh_question_cards(game, questionIds: ["Q1"])`

#### Scenario: `settle_question` re-settle of a revealed question returns the repaint hint

- **GIVEN** an already-revealed, already-keyed question `Q1`
- **WHEN** `settle_question({ game, questionId: "Q1", outcome: <corrected>, override: true })` succeeds
- **THEN** the result includes a `refreshHint` naming `refresh_question_cards(game, questionIds: ["Q1"])` (after the `compute_answers` reprocess step)

#### Scenario: `override_answer` returns the repaint hint

- **WHEN** `override_answer({ game, questionId: "Q1", userId, correct: true, reason })` succeeds
- **THEN** the result includes a `refreshHint` naming `refresh_question_cards(game, questionIds: ["Q1"])` (after any reprocess step)

#### Scenario: `remove_cheat` returns the repaint hint

- **WHEN** `remove_cheat({ game, cheaterUserId, questionId: "Q1" })` succeeds
- **THEN** the result includes a `refreshHint` naming `refresh_question_cards(game, questionIds: ["Q1"])`

### Requirement: `refresh_question_cards` MCP tool projects file state onto posted cards

The trivia plugin SHALL register on its `trivia:rounds` cron-only group an `admin`-tier MCP tool named `refresh_question_cards` taking `{ game: string, questionIds: string[] }`. The tool SHALL deterministically edit already-posted trivia question cards into their record's current state (see "Projection is state-complete") from the current `games/<game>/questions.json` + `games/<game>/answers.json`, calling `chat.update` once per **named** question.

#### Scenario: Revealed card rendering follows trivia-reveal-cards

- **WHEN** the tool projects a revealed card
- **THEN** it preserves the body, removes the answer-actions block, appends the static results footer per the question's stamped `revealResponses`, and appends the "See your answer" button, following the rules specified in `trivia-reveal-cards`
- **AND** its only effect is to bring each named card's Slack content in line with current file state

#### Scenario: Projection reads current verdicts without scoring

- **WHEN** a revealed state is projected
- **THEN** the tool assumes scoring has already run: it reads the CURRENT `answers.json` and never triggers scoring/judging itself
- **AND** callers run `compute_answers` first when verdicts must change

#### Scenario: Tool registers at admin tier under the new name

- **WHEN** the trivia plugin loads
- **THEN** `refresh_question_cards` is registered through the `trivia:rounds` handle with `minRole: "admin"`, callable as `mcp__trivia_rounds__refresh_question_cards`
- **AND** no tool named `update_answers_block` is registered

#### Scenario: Projects every named card

- **GIVEN** a batch of three processed questions `Q1`, `Q2`, `Q3` with scored rows in `answers.json`
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q1", "Q2", "Q3"] })` is called
- **THEN** each of the three question messages is edited via `chat.update` into its revealed state
- **AND** each edited card follows the `trivia-reveal-cards` rendering rules for that question's stamped `revealResponses` mode

#### Scenario: Repaints only the named card, leaving siblings untouched

- **GIVEN** a still-live batch `Q1`, `Q2`, `Q3` where `Q2` was just invalidated
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q2"] })` is called
- **THEN** only `Q2`'s card is edited (into its invalidated state)
- **AND** `Q1` and `Q3` keep their vote buttons and live state

#### Scenario: Unknown ids are reported, known ids still projected

- **GIVEN** a game containing `Q1` but not `ghost`
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q1", "ghost"] })` is called
- **THEN** `Q1`'s card is edited
- **AND** the result is `{ edited: ["Q1"], notFound: ["ghost"] }`

#### Scenario: All-unknown ids return an error

- **GIVEN** a game containing none of the requested ids
- **WHEN** `refresh_question_cards({ game, questionIds: ["nope"] })` is called
- **THEN** the tool returns an error result and edits no card

#### Scenario: Empty questionIds is rejected

- **WHEN** `refresh_question_cards({ game, questionIds: [] })` is called
- **THEN** the tool rejects the call (schema-level non-empty validation) and edits no card

#### Scenario: Duplicate ids are de-duplicated

- **GIVEN** a game containing `Q1` and `Q2`
- **WHEN** `refresh_question_cards({ game, questionIds: ["Q1", "Q1", "Q2"] })` is called
- **THEN** each of `Q1` and `Q2` is edited exactly once
- **AND** the result is `{ edited: ["Q1", "Q2"] }` (in `postedAt` order)

#### Scenario: Tool performs no scoring, judging, rollover, or new post

- **WHEN** `refresh_question_cards` runs
- **THEN** no `answers.json` row is added or re-scored, no freeform judge call is made, no season entry is mutated, and no new Slack message is posted

### Requirement: `refresh_question_cards` is the sole editor of posted cards

`refresh_question_cards` SHALL be the **sole editor of already-posted question cards** in the reveal flow. The only other `chat.update` writers of a question message SHALL be the live-interaction editors (roster updates, lock/unlock transitions), which render the same live projection. The tool SHALL NOT score answers, run the freeform judge, mutate season state, or post any new message.

#### Scenario: Reveal-flow card edits go through the tool

- **WHEN** a posted question card changes during the reveal flow
- **THEN** the edit is made by `refresh_question_cards`
- **AND** outside it, only roster updates and lock/unlock transitions edit the question message, rendering the same live projection

### Requirement: `refresh_question_cards` selects cards by question id

Selection SHALL be by question `id`: the tool repaints exactly the rows whose `id` appears in `questionIds`, in `postedAt`-ascending order, and SHALL leave every un-named row untouched. Duplicate ids within `questionIds` SHALL be de-duplicated, so each named card is edited at most once. The tool SHALL NOT accept a `batchId`; the internal `batchId` join key is never part of its input.

#### Scenario: batchId is not part of the input

- **WHEN** the tool's input schema is inspected
- **THEN** it takes `game` and `questionIds` only, and no `batchId`

### Requirement: Projection is state-complete

For each named question, `refresh_question_cards` SHALL determine the card's target state from the record alone, first match wins: (1) `invalidated: true` → INVALIDATED; (2) an answer key (per the answer-format handler's `hasAnswerKey`) AND `processedAt` set → REVEALED; (3) `answerLocked: true` → LOCKED; (4) otherwise → LIVE. The results footer SHALL NEVER be painted on a question whose `processedAt` is unset or whose answer key is absent.

#### Scenario: Each target state renders its own card

- **WHEN** a target state is projected
- **THEN** INVALIDATED removes the answer affordances and appends an "invalidated — <reason>" line, with no results footer and no post-game buttons
- **AND** REVEALED shows the results footer per `trivia-reveal-cards`, the stored `revealBlocks` narrative when present, and post-game buttons
- **AND** LOCKED removes the answer affordances and shows the locked notice, rendered identically to the `lock_questions` transition
- **AND** LIVE restores the original answer affordances from the stored `postedBlocks` (vote/answer buttons, hint button when present) plus the current live roster footer

#### Scenario: Reopened unlocked pending prediction repaints to its live look

- **GIVEN** a keyless, unlocked prediction (`answerLocked` unset) whose card was painted invalidated, then reopened via `settle_question({ reopen: true })`
- **WHEN** `refresh_question_cards({ game, questionIds: [id] })` is called
- **THEN** the card is rebuilt from `postedBlocks` into its live state (answer buttons + roster restored)
- **AND** no results footer and no invalidated line appear

#### Scenario: Reopened locked pending prediction repaints to its locked look

- **GIVEN** a keyless prediction with `answerLocked: true` whose card was painted invalidated, then reopened via `settle_question({ reopen: true })`
- **WHEN** `refresh_question_cards({ game, questionIds: [id] })` is called
- **THEN** the card is rebuilt from `postedBlocks` into its locked state (buttons removed, locked notice shown)
- **AND** no results footer and no invalidated line appear

#### Scenario: Keyed-but-unprocessed question never shows the footer

- **GIVEN** a fact question with an answer key, posted but not yet processed (`processedAt` unset), and not locked (`answerLocked` unset)
- **WHEN** `refresh_question_cards` is called naming it
- **THEN** the card is projected to its live state
- **AND** the results footer and correct answer are NOT painted

#### Scenario: Reopened-after-reveal question repaints without the footer until re-settled

- **GIVEN** a prediction invalidated at/after reveal (`invalidated: true`, `processedAt` set), whose card was already painted in its invalidated state via `refresh_question_cards`, then reopened (keyless again, `processedAt` retained)
- **WHEN** `refresh_question_cards` is called naming it
- **THEN** the card is projected to its locked/live state (keyless → precedence rule 2 does not match)
- **AND** after the question is settled and reprocessed, a further call projects the revealed card with the results footer

#### Scenario: Invalidated state takes precedence

- **GIVEN** an invalidated question that also has an answer key and `processedAt` set
- **WHEN** `refresh_question_cards` is called naming it
- **THEN** the card is painted in its invalidated state (no results footer)

#### Scenario: Staged and legacy rows are skipped

- **GIVEN** a named question with no `postedBlocks` or no parseable `messageLink`
- **WHEN** `refresh_question_cards` runs
- **THEN** the card is skipped with a logged warning and the remaining named cards still project

### Requirement: One rendering implementation per card state

The LIVE and LOCKED renderings SHALL be produced by the same single projection path used by the lock/unlock transition and the live roster editor; there SHALL be exactly one implementation of each card state's rendering.

#### Scenario: Live and locked cards share the transition renderer

- **WHEN** `refresh_question_cards` projects a LIVE or LOCKED card
- **THEN** it uses the same projection path as the lock/unlock transition and the live roster editor

### Requirement: `refresh_question_cards` appends stored `revealBlocks` when present

When projecting a question in its REVEALED state whose record carries `revealBlocks`, `refresh_question_cards` SHALL render the deterministic results footer (from `answers.json`, per the question's `revealResponses`) AND append the stored `revealBlocks` directly beneath the footer, before the "See your answer" button. The append SHALL be deterministic and idempotent.

#### Scenario: Card with stored blocks shows footer then narrative

- **GIVEN** a processed question whose record has `revealBlocks`
- **WHEN** `refresh_question_cards({ game, questionIds })` projects it
- **THEN** the edited card contains the preserved question body, then the deterministic results footer, then the stored `revealBlocks`, then the "See your answer" button

#### Scenario: Card without stored blocks is unchanged

- **GIVEN** a processed question with no `revealBlocks`
- **WHEN** `refresh_question_cards` projects it
- **THEN** the card shows only the deterministic footer, identical to facts-only behavior

#### Scenario: Re-projection after re-authoring reconciles the narrative

- **GIVEN** a card already projected with `revealBlocks` v1, then `set_reveal_narrative` overwrites them with v2
- **WHEN** `refresh_question_cards` is re-run for the question
- **THEN** the card shows v2 narrative beneath the re-derived footer
- **AND** the card is rebuilt from `postedBlocks` + footer + stored `revealBlocks`, never accumulating

### Requirement: `refresh_question_cards` reports each card's edit outcome

On success the tool SHALL return `{ game, edited: string[], skipped?: string[], notFound?: string[], errors?: Array<{ questionId, error }> }`. `edited` SHALL list only the ids whose `chat.update` Slack accepted. `skipped` lists named cards with no `postedBlocks` or `messageLink`. `notFound` lists ids matching no row. `errors` lists cards whose target state could not be built or whose `chat.update` failed. Optional fields appear only when non-empty.

#### Scenario: Error result only when nothing can match

- **WHEN** NONE of the requested ids match a row
- **THEN** the tool returns an error result and edits no card
- **AND** in every other case that passes input validation it returns the success shape (an empty `questionIds` fails input validation, as "Empty questionIds is rejected" states)

#### Scenario: Projection failures are cards whose target state cannot be built

- **WHEN** a named card's target state could not be built (e.g. a missing/invalid answer key or an I/O error)
- **THEN** it is listed in `errors`

#### Scenario: chat.update failures are reported in errors

- **GIVEN** a named card whose `chat.update` Slack rejects with `invalid_blocks`
- **WHEN** `refresh_question_cards` runs
- **THEN** the card is listed in `errors` with an error naming `invalid_blocks` and Slack's detail messages when Slack returned any
- **AND** the card is not listed in `edited`
- **AND** the other named cards are still projected, and the run remains retryable

#### Scenario: Cards without a posted message are skipped

- **GIVEN** a named question with no stored `postedBlocks` or no `messageLink`
- **WHEN** `refresh_question_cards` runs
- **THEN** no `chat.update` is made for it and it is listed in `skipped`, not in `edited`

### Requirement: `refresh_question_cards` keeps the thread's creationContext in step with the card

After each card that Slack accepts, `refresh_question_cards` SHALL replace the question thread's `creationContext` through `sdk.setThreadContext`, using the channel and timestamp of the card's `messageLink`: the revealed-question context for a REVEALED card, and the pending-question context for a LIVE, LOCKED or INVALIDATED card. A failure to set the context SHALL be logged and SHALL NOT remove the card from `edited`.

#### Scenario: Revealed card switches the thread to the revealed context

- **WHEN** `refresh_question_cards` paints a card as REVEALED and Slack accepts the edit
- **THEN** it calls `sdk.setThreadContext(<channel>, <card ts>, <revealed-question context>)`

#### Scenario: Live, locked and invalidated cards keep the pending context

- **WHEN** `refresh_question_cards` paints a card as LIVE, LOCKED or INVALIDATED and Slack accepts the edit
- **THEN** it sets the thread's context to the pending-question context
- **AND** an invalidated question stays on the pending context because its replacement may share the answer

#### Scenario: Context is untouched when the edit fails

- **WHEN** a card's `chat.update` fails
- **THEN** `sdk.setThreadContext` is not called for it

#### Scenario: Context failure does not fail the card

- **GIVEN** Slack accepts a card's edit
- **WHEN** `sdk.setThreadContext` rejects
- **THEN** the failure is logged and the card is still listed in `edited`
