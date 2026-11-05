## ADDED Requirements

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

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: `refresh_question_cards` result shape

**Reason**: Failed `chat.update` calls were swallowed and counted as edited. The replacement requirement, "`refresh_question_cards` reports each card's edit outcome", reports them in `errors` and adds `skipped`.

**Migration**: Readers of the result treat `edited` as accepted edits only, and read `skipped` and `errors` for the rest.
