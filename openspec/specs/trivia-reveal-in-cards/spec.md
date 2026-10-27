# trivia-reveal-in-cards

## Purpose

Support for persisting Claude-authored narrative commentary on revealed trivia question cards, gated by an `includeRevealInQuestions` axis. When enabled on a game or workspace, each revealed question card displays not just the deterministic facts footer (Answer / Correct / Incorrect / counts) but also a narrative block — the WHY, fun facts, "nobody cracked it" teaching — authored by Claude during the reveal process and persisted on the question record. The feature is disabled by default so existing games behave exactly as before.

## Requirements

### Requirement: `includeRevealInQuestions` axis resolves game → workspace → default

The trivia plugin SHALL support an `includeRevealInQuestions` setting with values `"yes" | "no"`, settable on a game (`TriviaGame.includeRevealInQuestions`) and on the workspace (`TriviaConfig.includeRevealInQuestions`). It SHALL be resolved by a dedicated resolver `resolveIncludeRevealInQuestions(game, workspace)` with the cascade `game → workspace → "no"`, mirroring `resolveAllTimeRow`.

#### Scenario: No season, slot, or registry membership

- **WHEN** the axis is resolved
- **THEN** there is NO season or slot tier
- **AND** the axis has NO `CascadeAxes`/`AXIS_REGISTRY` membership

#### Scenario: Game value wins over workspace

- **GIVEN** `game.includeRevealInQuestions === "yes"` and `workspace.includeRevealInQuestions === "no"`
- **WHEN** `resolveIncludeRevealInQuestions(game, workspace)` is called
- **THEN** it returns `"yes"`

#### Scenario: Default applies when unset

- **GIVEN** neither tier sets the axis
- **WHEN** `resolveIncludeRevealInQuestions(game, workspace)` is called
- **THEN** it returns `"no"` (the built-in default)
- **AND** the cards show the deterministic facts footer only, with the narrative living in the summary

#### Scenario: Invalid value rejected at parse time

- **WHEN** a game or workspace config supplies `includeRevealInQuestions: "maybe"` (any value other than the two literals)
- **THEN** the parser emits a field-scoped validation error and drops the value
- **AND** the rest of the entry is preserved

### Requirement: `revealBlocks` field on the question record

The `TriviaQuestion` type SHALL gain an optional `revealBlocks?: KnownBlock[]` field holding Claude-authored reveal **commentary** blocks for that question's card (the WHY / fun-fact / "nobody cracked it" teaching) — never the deterministic Answer/Correct/Incorrect facts, which are always rendered from `answers.json` by `refresh_question_cards`. The field SHALL be absent when `includeRevealInQuestions` is `"no"` and for all legacy rows.

#### Scenario: Field is optional and absent by default

- **WHEN** a question is posted in a game resolving `"no"`
- **THEN** its record has no `revealBlocks` field

### Requirement: Card carries facts plus authored narrative when axis is yes

When a question's game resolves `includeRevealInQuestions: "yes"`, its revealed card SHALL show the deterministic results footer (Answer / Correct / Incorrect / counts per the question's `revealResponses`, rendered from `answers.json`) AND, beneath it, the question's stored `revealBlocks` narrative. When the game resolves `"no"`, the card SHALL show only the deterministic footer (today's behavior).

#### Scenario: Yes mode appends narrative under the facts

- **GIVEN** a question in a `"yes"`-mode game with stored `revealBlocks` and scored answers
- **WHEN** its card is projected at reveal
- **THEN** the card shows the deterministic footer AND the stored `revealBlocks` narrative directly below it
- **AND** the "See your answer" button remains the final actions block

#### Scenario: No mode card is facts-only

- **GIVEN** a question in a `"no"`-mode game
- **WHEN** its card is projected at reveal
- **THEN** the card shows only the deterministic footer, with no appended narrative

### Requirement: Reprocessing an already-posted batch re-authors the per-card narrative

When an admin reprocesses an already-posted batch (`compute_answers` reprocess mode followed by `refresh_question_cards`), the reprocess runbook SHALL instruct Claude to re-author each reprocessed question's per-card narrative via `set_reveal_narrative` BEFORE calling `refresh_question_cards`, exactly as the fresh-reveal flow does — but ONLY when `includeRevealInQuestions` resolves to `"yes"` for the game.

#### Scenario: Re-authored narrative matches the current mode and verdicts

- **WHEN** Claude re-authors a reprocessed question's narrative
- **THEN** the narrative conforms to the question's now-current `revealResponses` mode (e.g. it MUST NOT quote a player's typed answer that the current mode hides)
- **AND** it conforms to the verdicts re-derived by the reprocess (e.g. it MUST NOT assert a player was correct when the re-judge flipped that verdict to incorrect)

#### Scenario: Runbook step is prompt-only

- **WHEN** the reprocess authoring step is in effect
- **THEN** it lives as an authoring step in the runbook in `triviaCheckInstruction.ts` ("Correcting an already-posted batch")
- **AND** it introduces no new tool, payload field, or code path

#### Scenario: revealResponses dropped to just-correctness then reprocessed

- **GIVEN** a posted freeform batch whose cards were revealed with `revealResponses: "yes"` and whose narrative quotes a player's typed answer ("you said Swiss")
- **AND** the game resolves `includeRevealInQuestions: "yes"`
- **WHEN** an admin changes `revealResponses` to `"just-correctness"` and reprocesses the batch
- **THEN** the runbook instructs Claude to call `set_reveal_narrative` for each reprocessed card before `refresh_question_cards`
- **AND** the re-authored narrative no longer quotes the player's typed answer

#### Scenario: Reprocess with includeRevealInQuestions no does not author narrative

- **GIVEN** a posted batch on a game that resolves `includeRevealInQuestions: "no"`
- **WHEN** an admin reprocesses the batch
- **THEN** the runbook does NOT instruct Claude to call `set_reveal_narrative`, matching the fresh-reveal flow
- **AND** the cards remain facts-only after `refresh_question_cards`

### Requirement: `set_reveal_narrative` persists authored reveal blocks

The trivia plugin SHALL register on its `trivia:rounds` cron-only group an `admin`-tier MCP tool `set_reveal_narrative` taking `{ game: string, questionId: string, revealBlocks: KnownBlock[] }`. It SHALL idempotently write `revealBlocks` onto the named question's record in `games/<game>/questions.json`, perform NO Slack write, and reject the call (returning an error, writing nothing) when `resolveIncludeRevealInQuestions` for the question's game/workspace is `"no"`.

#### Scenario: Tool registers under the new name

- **WHEN** the trivia plugin loads
- **THEN** `set_reveal_narrative` is registered through the `trivia:rounds` handle with `minRole: "admin"`, callable as `mcp__trivia_rounds__set_reveal_narrative`
- **AND** no tool named `update_question` is registered

#### Scenario: Persists blocks when axis is yes

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `set_reveal_narrative({ game, questionId: "Q1", revealBlocks: [<blocks>] })` is called
- **THEN** `Q1`'s record carries those `revealBlocks` and no Slack message is edited (`refresh_question_cards` is the sole card editor in the reveal flow)

#### Scenario: Re-calling overwrites

- **WHEN** `set_reveal_narrative` is called twice for the same question with different blocks
- **THEN** the record holds only the second call's blocks (re-calling replaces the stored blocks rather than appending)

#### Scenario: Rejected when axis is no

- **GIVEN** a game resolving `includeRevealInQuestions: "no"`
- **WHEN** `set_reveal_narrative({ game, questionId: "Q1", revealBlocks: [<blocks>] })` is called
- **THEN** the call returns an error and `Q1`'s record gains no `revealBlocks`

### Requirement: `set_reveal_narrative` validates the authored blocks

`set_reveal_narrative` SHALL check `revealBlocks` against Slack's per-block limits (the same checks `post_questions` applies to authored blocks) and SHALL return an error naming each violating field, storing nothing, when any check fails.

#### Scenario: Oversized narrative section is refused

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `set_reveal_narrative` is called with a section whose text exceeds 3000 characters
- **THEN** the call returns an error naming that block's text field and the limit
- **AND** the question record's `revealBlocks` is unchanged

#### Scenario: Valid narrative is stored

- **GIVEN** a game resolving `includeRevealInQuestions: "yes"`
- **WHEN** `set_reveal_narrative` is called with blocks within every limit
- **THEN** the question record carries those `revealBlocks`
