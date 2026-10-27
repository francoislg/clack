# Spec Delta

## MODIFIED Requirements

### Requirement: buildGameSpecs emits a prep spec when prepCron is set

The `buildGameSpecs` function SHALL emit exactly three `CronJobSpec` entries per game when `game.prepCron` is set: `<name>:prep`, `<name>:question`, `<name>:reveal`. When `game.prepCron` is absent, the function SHALL emit only two specs (`<name>:question`, `<name>:reveal`).

#### Scenario: Prep spec fields

- **GIVEN** a game with `prepCron` set
- **WHEN** `buildGameSpecs` builds its prep spec
- **THEN** the spec has `specKey: \`${game.name}:prep\``, `name: \`Trivia: ${game.name} — prep\``, and `cronExpression: game.prepCron`
- **AND** it has **no `channel` field** (channelless)
- **AND** it has `timezone: game.timezone` and `prompt: substituteGame(PREP_QUESTIONS_INSTRUCTIONS, game.name)`
- **AND** it has `requiredTools: PREP_REQUIRED_TOOLS` — the list `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__find_previous_questions", "mcp__trivia_rounds__save_question"]`, NOTABLY without `mcp__trivia_rounds__post_questions`
- **AND** it has `submitResponseMode: "skipped"`, `toolGroups: [rounds]` (the `trivia:rounds` handle), and `attachedTopics: ["commons-image-search:search", "brave-image-search:search", "coverart-image-search:search", "tmdb-image-search:search"]`; it does not list `trivia`, whose plugin topic every trivia fire loads implicitly
- **AND** it has `skipDates: game.skipDates` (same propagation as question and reveal)

#### Scenario: Three specs emitted when prepCron is set

- **GIVEN** a game with valid `prepCron`, `questionCron`, `revealCron`
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** the returned spec list has length 3
- **AND** the spec keys, in order, are `<name>:prep`, `<name>:question`, `<name>:reveal`
- **AND** the prep spec has no `channel` field
- **AND** the prep spec's `requiredTools` does NOT contain `mcp__trivia_rounds__post_questions`

#### Scenario: Two specs emitted when prepCron is absent

- **GIVEN** a game with no `prepCron`, valid `questionCron`, `revealCron`
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** the returned spec list has length 2
- **AND** the spec keys are `<name>:question`, `<name>:reveal`
- **AND** no prep spec is present

#### Scenario: skipDates propagate to all emitted specs

- **GIVEN** a game with `prepCron` set
- **AND** `config.trivia.offDays` contains entries that produce a non-empty `skipDates`
- **WHEN** `buildGameSpecs` is called
- **THEN** all three emitted specs (prep, question, reveal) have the same `skipDates` array

### Requirement: buildGameSpecs emits a lock spec when lockCron is set

The `buildGameSpecs` function SHALL emit an ADDITIONAL `CronJobSpec` with `specKey: \`${game.name}:lock\`` for a game whose `game.lockCron` is set, in addition to whatever question/reveal (and optional prep) specs it already emits. When `game.lockCron` is absent, NO lock spec SHALL be emitted.

#### Scenario: Lock spec fields

- **GIVEN** a game with `lockCron` set
- **WHEN** `buildGameSpecs` builds its lock spec
- **THEN** the spec has `specKey: \`${game.name}:lock\``, `name: \`Trivia: ${game.name} — lock\``, and `cronExpression: game.lockCron`
- **AND** it has **no `channel` field** (channelless — it edits existing cards via `chat.update` and posts nothing)
- **AND** it has `timezone: game.timezone` and a `prompt` of instructions directing Claude to call `lock_questions` for the game
- **AND** it has `requiredTools: ["mcp__trivia_rounds__lock_questions"]` — NOTABLY without `mcp__trivia_rounds__post_questions`
- **AND** it has `submitResponseMode: "skipped"` and `toolGroups: [rounds]` (the `trivia:rounds` handle), with no `attachedTopics`; the `trivia` plugin topic loads implicitly
- **AND** it has `skipDates: game.skipDates` (same propagation as the other specs)

#### Scenario: Lock spec emitted when lockCron is set

- **GIVEN** a game with valid `questionCron`, `revealCron`, and `lockCron`
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** the returned spec list includes a spec whose `specKey` is `<name>:lock`
- **AND** that spec has no `channel` field and `submitResponseMode: "skipped"`
- **AND** its `requiredTools` is `["mcp__trivia_rounds__lock_questions"]` and does NOT contain `mcp__trivia_rounds__post_questions`

#### Scenario: No lock spec when lockCron is absent

- **GIVEN** a game with valid `questionCron` and `revealCron` but no `lockCron`
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** no spec with a `<name>:lock` key is present
- **AND** the spec set holds only the question, reveal and (when `prepCron` is set) prep specs

#### Scenario: skipDates propagate to the lock spec

- **GIVEN** a game with `lockCron` set
- **AND** `config.trivia.offDays` produces a non-empty `skipDates`
- **WHEN** `buildGameSpecs` is called
- **THEN** the emitted lock spec carries the same `skipDates` array as the question and reveal specs

### Requirement: Trivia Question Spec Required Tools

The question spec's `requiredTools` SHALL be `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__post_questions"]` when `game.format?.flexible !== true`, and `["mcp__trivia_rounds__get_ideas"]` when it is `true`. `mcp__trivia_rounds__find_previous_questions`, `mcp__trivia_rounds__find_previous_subjects`, and `mcp__trivia_rounds__save_question` SHALL NOT appear in the list.

#### Scenario: Why the non-flexible list holds two tools

- **GIVEN** a non-flexible game
- **WHEN** its question spec is built
- **THEN** `get_ideas` is listed because it opens every generation flow
- **AND** `post_questions` is listed because it is the guaranteed deliverable of a non-flexible fire (at least one question is always posted), so the gate ensures the run cannot terminate without dispatching it

#### Scenario: Why generation-helper tools are not listed

- **WHEN** the question list is built
- **THEN** `find_previous_questions` is absent because the duplicate-check gate is skipped by some generation paths (e.g. predictions)
- **AND** `find_previous_subjects` is absent because it runs only in the image subflow
- **AND** `save_question` is absent because it is skipped when a slot is served from the staged pool

#### Scenario: Non-flexible question spec requiredTools

- **GIVEN** a game whose effective format is not flexible (`game.format?.flexible !== true`)
- **WHEN** the resulting `<name>:question` spec is inspected
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__post_questions"]`
- **AND** it does NOT include `mcp__trivia_rounds__find_previous_questions`, `mcp__trivia_rounds__find_previous_subjects`, or `mcp__trivia_rounds__save_question`

#### Scenario: Flexible game question spec omits post_questions

- **GIVEN** a game with `format.flexible === true`
- **WHEN** the resulting `<name>:question` spec is inspected
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__get_ideas"]`
- **AND** it does NOT include `mcp__trivia_rounds__post_questions` (a flexible fire may legitimately post zero questions, so `post_questions` is not guaranteed and SHALL NOT be required)

### Requirement: Trivia Reveal Spec Required Tools

The reveal spec's `requiredTools` SHALL be `["mcp__trivia_rounds__compute_answers"]` — a single-tool list — and SHALL NOT vary with `trivia.seasons.enabled`. `mcp__trivia_management__settle_question`, `mcp__trivia_rounds__refresh_question_cards`, `mcp__trivia_rounds__end_season`, and `mcp__trivia_rounds__set_reveal_narrative` are each conditional and SHALL NOT appear.

#### Scenario: compute_answers runs on every reveal

- **WHEN** a reveal fires, including an empty batch
- **THEN** `compute_answers` is called (returning `reveals: []` for an empty batch)
- **AND** it is the only tool called on every reveal

#### Scenario: Seasons behavior is not gated

- **GIVEN** `trivia.seasons.enabled` is `true`
- **WHEN** a reveal fires
- **THEN** seasons-specific behavior (the `seasonStatus` field, season close via `end_season`) is invoked by the reveal prompt only when applicable, never on every fire
- **AND** it is therefore not gated

#### Scenario: Reveal spec requiredTools is the single-tool compute list

- **GIVEN** any game
- **WHEN** the trivia plugin builds the reveal spec
- **THEN** the spec's `requiredTools` equals `["mcp__trivia_rounds__compute_answers"]`
- **AND** it does NOT include `mcp__trivia_management__settle_question`, `mcp__trivia_rounds__refresh_question_cards`, `mcp__trivia_rounds__end_season`, or `mcp__trivia_rounds__set_reveal_narrative`

#### Scenario: Reveal requiredTools does not vary with seasons

- **GIVEN** two configs identical except `trivia.seasons.enabled` is `false` in one and `true` in the other
- **WHEN** the reveal spec is built for the same game under each config
- **THEN** both reveal specs' `requiredTools` equal `["mcp__trivia_rounds__compute_answers"]`
- **AND** the two lists are byte-identical
