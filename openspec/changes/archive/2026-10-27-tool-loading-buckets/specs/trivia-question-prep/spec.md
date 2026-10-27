# Spec Delta

## MODIFIED Requirements

### Requirement: Optional prep cron on TriviaGame

The Trivia plugin SHALL accept an optional `prepCron: string` field on `TriviaGame`. When present, the field SHALL be a valid cron expression evaluated in the game's declared `timezone`, validated by the parser via the existing cron-expression validator. When absent, the game SHALL keep the two-cron behavior (question + reveal only).

#### Scenario: Game with prepCron emits three cron specs

- **GIVEN** `config.trivia.games[0] = { name: "main", channel: "C123", prepCron: "30 8 * * *", questionCron: "0 9 * * *", revealCron: "0 17 * * *", timezone: "America/New_York" }`
- **WHEN** the trivia plugin loads and calls `buildGameSpecs(games)`
- **THEN** the returned spec list contains exactly three specs for game `main`: `main:prep`, `main:question`, `main:reveal`
- **AND** the prep spec is channelless (no `channel` field)
- **AND** the prep spec's `requiredTools` is `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__find_previous_questions"]` — it does NOT include `mcp__trivia_rounds__save_question` (a full pool legitimately no-ops, calling `save_question` zero times) or `mcp__trivia_rounds__post_questions`
- **AND** the prep spec's `submitResponseMode` is `"skipped"`
- **AND** the prep spec's `toolGroups` holds the `trivia:rounds` handle, and its `attachedTopics` names `commons-image-search:search`, `brave-image-search:search`, `coverart-image-search:search` and `tmdb-image-search:search` but not `trivia`, whose plugin topic loads implicitly

#### Scenario: Game without prepCron emits two cron specs

- **GIVEN** `config.trivia.games[0]` has no `prepCron` field
- **WHEN** `buildGameSpecs` is called
- **THEN** the returned spec list contains exactly two specs for that game: `<name>:question` and `<name>:reveal`
- **AND** the question spec's `requiredTools` includes `mcp__trivia_rounds__post_questions` when the game is not flexible

#### Scenario: Malformed prepCron is dropped with a warning

- **GIVEN** `config.trivia.games[0].prepCron = "not a cron"`
- **WHEN** the games parser runs
- **THEN** the `prepCron` field is dropped from the parsed result
- **AND** a structured warning is logged naming the game and the offending value
- **AND** the game still loads with the other fields preserved, emitting two specs (no prep)
- **AND** the drop happens at parse time

#### Scenario: skipDates propagate to the prep spec

- **GIVEN** a game has `prepCron` set
- **AND** `config.trivia.offDays` contains at least one entry
- **WHEN** `buildGameSpecs` is called
- **THEN** the prep spec's `skipDates` matches the question and reveal specs' `skipDates` exactly

### Requirement: Prep cron required-tools list is the always-run discovery pair

The cron spec emitted for `<name>:prep` SHALL declare a `requiredTools` list of exactly `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__find_previous_questions"]` — the two read-only discovery calls the prep prompt makes on every run (the staged-pool check and the idea roll). It SHALL NOT include `mcp__trivia_rounds__save_question` or `mcp__trivia_rounds__post_questions`.

#### Scenario: Why save_question is not required

- **WHEN** a prep fire's pool is already full
- **THEN** it correctly generates nothing, so `save_question` is called zero times; gating on it would force the run to fabricate a question

#### Scenario: Posting is blocked structurally, not by requiredTools

- **WHEN** a prep run executes
- **THEN** its inability to post a Slack message is enforced structurally by the channelless cron declaration (which restricts `submit_response` to `{ skip_response: true }`), NOT by the `requiredTools` list
- **AND** `requiredTools` is the must-call gate and does not restrict which tools are available to the run

#### Scenario: Prep required-tools list excludes save_question and post_questions

- **GIVEN** the prep cron spec has been emitted
- **WHEN** its `requiredTools` is inspected
- **THEN** it equals `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__find_previous_questions"]`
- **AND** it does NOT include `mcp__trivia_rounds__save_question` or `mcp__trivia_rounds__post_questions`

#### Scenario: Full-pool prep fire terminates without save_question

- **GIVEN** a prep fire begins with every slot already staged in the pool
- **WHEN** the run generates no new questions and calls `submit_response({ skip_response: true })`
- **THEN** the required-tools gate does NOT block termination on a missing `save_question` call
- **AND** the run terminates cleanly without fabricating a question
