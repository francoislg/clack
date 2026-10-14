# trivia-question-hints Specification

## Purpose

Support for optional question hints at four configuration tiers (workspace, per-game, per-season, per-slot) with two rendering modes (button-based or inline context blocks) and an optional difficulty threshold.

## Requirements

### Requirement: Hint axis on TriviaConfig, TriviaGame, SeasonEntry, and SeasonFormatSlot

The Trivia plugin's runtime configuration SHALL accept an optional `hint` axis at four tiers: workspace, per-game, per-season, and per-slot. The axis SHALL have the shape:

```ts
type HintMode = "none" | "button" | "inline";
type DifficultyBucket = "easy" | "medium" | "hard";

interface TriviaHintConfig {
  mode: HintMode;
  minDifficulty?: DifficultyBucket; // when omitted, no difficulty threshold is applied
}
```

The parser SHALL validate `mode` against the three allowed values and `minDifficulty` against the three allowed bucket names. Invalid entries SHALL be dropped with a logged warning naming the tier and the violating field.

#### Scenario: Tier locations

- **WHEN** the config is loaded
- **THEN** the `hint` axis is read from workspace (`config.trivia.hint`), per-game (`config.trivia.games[i].hint`), per-season (`SeasonEntry.hint`), and per-slot (`SeasonFormatSlot.hint`)

#### Scenario: minDifficulty parked under mode none

- **WHEN** a tier sets `hint = { mode: "none", minDifficulty: "hard" }`
- **THEN** the parser accepts `minDifficulty` even though it has no runtime effect
- **AND** storing it is a no-op the admin can use to "park" a threshold across enable/disable toggles

#### Scenario: Valid hint config accepted at every tier

- **GIVEN** `config.trivia.hint = { mode: "button" }`
- **AND** `config.trivia.games[0].hint = { mode: "inline", minDifficulty: "medium" }`
- **WHEN** the config is loaded
- **THEN** both fields parse cleanly and are exposed on the parsed `TriviaConfig` and `TriviaGame` records exactly as written

#### Scenario: Invalid mode rejected

- **GIVEN** a config with `trivia.hint = { mode: "popup" }`
- **WHEN** the config is loaded
- **THEN** the `hint` field is dropped at that tier with a logged warning naming `popup` as not in `["none", "button", "inline"]`
- **AND** the cascade for the remaining tiers is unaffected
- **AND** this matches the lenient drop-on-invalid policy used by the other cascading axes

#### Scenario: Invalid minDifficulty rejected

- **GIVEN** a config with `trivia.games[0].hint = { mode: "button", minDifficulty: "trivial" }`
- **WHEN** the config is loaded
- **THEN** the `hint` field is dropped at that tier with a logged warning naming `trivial` as not in `["easy", "medium", "hard"]`

#### Scenario: Default fallthrough

- **GIVEN** no tier sets `hint`
- **WHEN** `resolveHintConfig(...)` is called for any slot/season/game combination
- **THEN** it returns `{ mode: "none" }` (the built-in default)

### Requirement: resolveHintConfig cascade ordering

The Trivia plugin SHALL provide a `resolveHintConfig(slotIndex, season, game, workspace)` helper that returns the first tier in the cascade order to supply a `hint` value, using whole-object replace per tier. The cascade order SHALL be: `season.format.questions[slotIndex].hint` (when `slotIndex !== null` and the slot exists) → `season.hint` → `game.hint` → `workspace.hint` → the built-in default `{ mode: "none" }`.

#### Scenario: Slot tier wins over season

- **GIVEN** `season.format.questions[2].hint = { mode: "button" }`
- **AND** `season.hint = { mode: "inline" }`
- **WHEN** `resolveHintConfig(2, season, game, workspace)` is called
- **THEN** the helper returns `{ mode: "button" }`
- **AND** the slot's object replaces the lower tiers whole, with no field-level merging between tiers

#### Scenario: Game tier wins when season absent

- **GIVEN** `season.hint` is absent
- **AND** `game.hint = { mode: "inline", minDifficulty: "hard" }`
- **AND** `workspace.hint = { mode: "button" }`
- **WHEN** `resolveHintConfig(null, season, game, workspace)` is called
- **THEN** the helper returns `{ mode: "inline", minDifficulty: "hard" }`

#### Scenario: Falls through to default when no tier set

- **WHEN** `resolveHintConfig(null, null, null, null)` is called
- **THEN** the helper returns `{ mode: "none" }`

### Requirement: minDifficulty filter applied at get_ideas time

The `get_ideas` tool SHALL, after rolling the question's difficulty bucket and resolving the hint config via `resolveHintConfig`, compute an `effectiveHintMode` by applying the resolved `minDifficulty` threshold to the resolved mode. The payload SHALL include `suggestedHintMode: "none" | "button" | "inline"` carrying `effectiveHintMode`.

#### Scenario: effectiveHintMode rule

- **WHEN** `get_ideas` computes `effectiveHintMode`
- **THEN** it is `"none"` when `resolved.mode === "none"`
- **AND** it is `resolved.mode` when `resolved.mode !== "none"` and `resolved.minDifficulty` is absent
- **AND** when `resolved.mode !== "none"` and `resolved.minDifficulty` is set, it is `resolved.mode` IFF the rolled difficulty bucket is at or above `resolved.minDifficulty` in the ordering `easy < medium < hard`, otherwise `"none"`

#### Scenario: hintGuidance content

- **WHEN** `suggestedHintMode !== "none"`
- **THEN** the payload also includes a `hintGuidance: string` field carrying constraints for Claude: write a single concise hint (≤140 chars) that nudges toward the answer WITHOUT stating or paraphrasing it, then self-review the draft and rewrite if it reveals too much

#### Scenario: Threshold suppresses hint on easy question

- **GIVEN** the resolved hint config is `{ mode: "button", minDifficulty: "medium" }`
- **AND** `get_ideas` rolls `suggestedDifficulty: "Easy"`
- **WHEN** the payload is returned
- **THEN** `suggestedHintMode` is `"none"`
- **AND** `hintGuidance` is absent

#### Scenario: Threshold met — hint surfaced

- **GIVEN** the resolved hint config is `{ mode: "inline", minDifficulty: "medium" }`
- **AND** `get_ideas` rolls `suggestedDifficulty: "Medium"`
- **WHEN** the payload is returned
- **THEN** `suggestedHintMode` is `"inline"`
- **AND** `hintGuidance` is present

#### Scenario: No threshold configured — hint always surfaced when mode is non-none

- **GIVEN** the resolved hint config is `{ mode: "button" }` (no `minDifficulty`)
- **AND** `get_ideas` rolls `suggestedDifficulty: "Easy"`
- **WHEN** the payload is returned
- **THEN** `suggestedHintMode` is `"button"`
- **AND** `hintGuidance` is present

#### Scenario: Mode is none — no hint regardless of difficulty

- **GIVEN** the resolved hint config is `{ mode: "none" }`
- **WHEN** the payload is returned
- **THEN** `suggestedHintMode` is `"none"`
- **AND** `hintGuidance` is absent

### Requirement: Hint drafting with self-review in the question-generation prompt

The trivia plugin's question-generation prompt (`scheduledPrompts.ts`) SHALL include a hint-drafting step that fires AFTER the question + answer + explanation are settled but BEFORE `save_question` is called. The step SHALL be conditional on `suggestedHintMode !== "none"`. The prompt SHALL explicitly permit Claude to OMIT the hint entirely if no useful nudge exists for the question.

#### Scenario: Prompt includes hint step when suggestedHintMode is non-none

- **GIVEN** a question generation session where `get_ideas` returned `suggestedHintMode: "button"`
- **WHEN** the prompt is assembled
- **THEN** the prompt includes a hint-drafting step instructing Claude to draft + self-review + pass `hint` to `save_question`
- **AND** the step includes at least one bad-example and one good-example contrast
- **AND** the examples are concrete bad (answer-revealing) and good (semantically-adjacent) hints that anchor Claude's self-review

#### Scenario: Draft, self-review, and pass the hint

- **WHEN** the hint-drafting step runs
- **THEN** it instructs Claude to (1) draft a hint (≤140 chars) that nudges toward the answer without stating it; (2) self-review the draft, checking whether it states the answer outright OR paraphrases it closely, and if either, rewrite as a softer nudge that points to the semantic neighborhood without revealing the specific answer; (3) pass the final hint to `save_question` as `hint: { mode: suggestedHintMode, text: "<final text>" }`

#### Scenario: Self-review stays in the generation session

- **WHEN** Claude self-reviews a hint draft
- **THEN** the self-review runs inside the same Claude session as the question generation
- **AND** NO separate Claude session, judge call, or post-save validation pass is required

#### Scenario: Prompt omits hint step when suggestedHintMode is none

- **GIVEN** `get_ideas` returned `suggestedHintMode: "none"`
- **WHEN** the prompt is assembled
- **THEN** the prompt does NOT instruct Claude to draft a hint

#### Scenario: Claude may omit hint despite suggestion

- **GIVEN** the prompt instructs Claude to draft a hint
- **WHEN** Claude decides no useful nudge exists for the question
- **THEN** Claude calls `save_question` WITHOUT a `hint` field
- **AND** the call succeeds (see `save_question` validation requirement)
- **AND** this is the intended outcome: better to ship no hint than a hint that gives away the answer

### Requirement: save_question accepts and persists hint

The `save_question` MCP tool SHALL accept an optional `hint` field of shape `{ mode: "button" | "inline"; text: string }`. Mode `"none"` SHALL be unrepresentable on input — to indicate no hint, the field MUST be omitted entirely. When `hint` is provided, `text` MUST be a string that, after trimming, is non-empty and ≤140 characters; failing values SHALL produce a structured error and reject the call.

#### Scenario: Mode not cross-checked against the cascade

- **GIVEN** the cascade resolves hint mode `"inline"`
- **WHEN** `save_question` is called with `hint: { mode: "button", text: "..." }`
- **THEN** the validator does not cross-check `hint.mode` against the cascade-resolved mode
- **AND** Claude is the source of truth for what mode to stamp on the record, since the cascade is advisory and the stamp is what later drives rendering

#### Scenario: Valid button hint accepted

- **WHEN** `save_question(..., hint: { mode: "button", text: "Think about a primary color." })` is called
- **THEN** the question record is written with `hint: { mode: "button", text: "Think about a primary color." }`
- **AND** `clickedBy` is absent on the persisted record

#### Scenario: Valid inline hint accepted

- **WHEN** `save_question(..., hint: { mode: "inline", text: "💡 a kind of fruit" })` is called
- **THEN** the question record is written with the trimmed text and `mode: "inline"`

#### Scenario: Empty text rejected

- **WHEN** `save_question(..., hint: { mode: "button", text: "   " })` is called
- **THEN** the call is rejected with a structured error referencing the non-empty constraint

#### Scenario: Over-140-char text rejected

- **GIVEN** `text` is 200 characters
- **WHEN** `save_question(..., hint: { ... })` is called
- **THEN** the call is rejected with a structured error naming the 140-char cap

#### Scenario: Hint omitted is allowed

- **GIVEN** `get_ideas` returned `suggestedHintMode: "button"`
- **WHEN** `save_question` is called WITHOUT a `hint` field
- **THEN** the call succeeds and the persisted record has no `hint` field

#### Scenario: Mode "none" rejected on save

- **WHEN** `save_question(..., hint: { mode: "none", text: "anything" })` is called
- **THEN** the call is rejected with a structured error stating `mode` must be `"button"` or `"inline"`

### Requirement: Hint persisted on the question record

The question record stored in `data/plugins/trivia/games/<game>/questions.json` SHALL gain an optional field `hint?: { mode: "button" | "inline"; text: string; clickedBy?: string[] }`. The `clickedBy` field SHALL be absent at save time; it is populated later by the hint button handler (see the click-tracking requirement).

#### Scenario: Saved hint has no clickedBy

- **WHEN** `save_question` persists a question with a `hint`
- **THEN** the stored `hint` carries `mode` and `text` and no `clickedBy`

#### Scenario: Records without a hint are unaffected

- **GIVEN** an existing question record without the `hint` field
- **WHEN** it is loaded and posted
- **THEN** it loads and posts identically to a record of a deployment without hints

### Requirement: Hint button handler opens a modal and tracks clicks

The Trivia plugin SHALL register a Slack action handler matching `plugin:trivia:hint:*` (where `*` is a question ID). On click, the handler SHALL acknowledge the action (`ack()`), parse the question ID from the action ID, resolve the game that owns the question, load the question record, and open a **modal** via `client.views.open` using the `trigger_id` from the action body. The handler SHALL NOT use `chat.postEphemeral` for any hint delivery.

#### Scenario: Modal is display-only

- **WHEN** the handler opens the hint modal
- **THEN** the modal carries a Close button and NO submit button, so no `view_submission` event is produced and NO view handler is registered for it
- **AND** when `record.hint` is present, the modal body contains the question statement alongside the hint text (`<localized "💡 Hint:"> <record.hint.text>`) so the clicker has context
- **AND** the modal title comes from a localized key

#### Scenario: Modal strings are localized

- **WHEN** the handler builds any modal string
- **THEN** it goes through `sdk.t()` with keys registered in the plugin's dictionary (EN source of truth, FR translation)

#### Scenario: Slack client unavailable — handler returns without throwing

- **GIVEN** the Slack client is unavailable
- **WHEN** a user clicks `plugin:trivia:hint:<questionId>`
- **THEN** the handler logs a warning and returns without throwing (no modal can be opened in that case)

#### Scenario: First click — modal opened, user added to clickedBy

- **GIVEN** a question record `Q1` with `hint: { mode: "button", text: "Think about a primary color." }` and no `clickedBy`
- **WHEN** user `U123` clicks `plugin:trivia:hint:Q1`
- **THEN** the handler calls `ack()` first
- **AND** a modal is opened via `client.views.open` for `U123` containing the question text and `💡 <Hint:> Think about a primary color.`
- **AND** no `chat.postEphemeral` call is made
- **AND** `Q1.hint.clickedBy` on disk becomes `["U123"]`

#### Scenario: Repeat click from same user — fresh modal, no duplicate in clickedBy

- **GIVEN** `Q1.hint.clickedBy = ["U123"]` (from a prior click)
- **WHEN** user `U123` clicks the button a second time
- **THEN** another modal is opened for `U123`
- **AND** `Q1.hint.clickedBy` remains `["U123"]` (no duplicate added)

#### Scenario: Different user clicks — added to clickedBy

- **GIVEN** `Q1.hint.clickedBy = ["U123"]`
- **WHEN** user `U456` clicks the button
- **THEN** `Q1.hint.clickedBy` becomes `["U123", "U456"]` (or any order — set semantics)

#### Scenario: Missing hint — graceful fallback modal

- **GIVEN** a question record with no `hint` field (stale message)
- **WHEN** a user clicks `plugin:trivia:hint:<questionId>`
- **THEN** a modal is opened with the localized "No hint available for this question" message
- **AND** no error is thrown
- **AND** the same fallback applies to an edited record whose `hint` was removed
- **AND** no `clickedBy` mutation is attempted

#### Scenario: Missing trigger_id — handler returns without throwing

- **GIVEN** an action body that lacks a `trigger_id`
- **WHEN** a user clicks `plugin:trivia:hint:<questionId>`
- **THEN** the handler logs a warning and returns
- **AND** no modal is opened and no error is thrown

#### Scenario: clickedBy not surfaced at reveal

- **GIVEN** `Q1.hint.clickedBy = ["U123", "U456"]`
- **WHEN** `process_reveal_answers` runs for `Q1`'s game
- **THEN** the reveal payload sent to Slack does NOT include `clickedBy` data
- **AND** the round summary does NOT mention hint usage
- **AND** scoring is computed identically to a question with no `hint` field

#### Scenario: Handler acknowledges within Slack's 3-second window

- **WHEN** a user clicks `plugin:trivia:hint:<questionId>`
- **THEN** the handler calls `ack()` before any other async work (modal open, question load, record update)

### Requirement: Hint clicks are tracked for button mode only

When the question's `hint.mode === "button"`, the hint button handler SHALL atomically update the question record to add the clicker's user ID to `hint.clickedBy`, deduped: if the user is already in `clickedBy`, the array SHALL NOT be modified, and a repeat click from the same user SHALL open a fresh modal without adding a duplicate entry. The handler SHALL NOT update `clickedBy` when `record.hint?.mode === "inline"`.

#### Scenario: Inline hint never mutates clickedBy

- **GIVEN** a question record whose `hint.mode` is `"inline"`
- **WHEN** the hint button handler is invoked for it
- **THEN** `clickedBy` is not updated
- **AND** this guard is defensive, since inline mode never produces a button click in the first place

### Requirement: clickedBy stays internal

The hint button handler SHALL NOT surface `clickedBy` data anywhere user-facing — no inclusion in reveal blocks, round summaries, leaderboard, or `submit_response` payloads. The field is internal analytics.

#### Scenario: clickedBy absent from leaderboard and responses

- **GIVEN** a question whose `hint.clickedBy` is non-empty
- **WHEN** the leaderboard is rendered or a `submit_response` payload is built
- **THEN** neither contains `clickedBy` data
