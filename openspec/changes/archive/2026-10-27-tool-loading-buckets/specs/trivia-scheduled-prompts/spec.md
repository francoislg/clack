# Spec Delta

## MODIFIED Requirements

### Requirement: requiredTools per spec

The `buildGameSpecs` function SHALL emit `requiredTools` for each cron spec containing ONLY tools called on 100% of valid runs of that spec (the `submit_response` gate force-calls every listed tool, so a conditional tool would be forced on runs where it does not apply). Listed tools SHALL use their `trivia:rounds` full names (`mcp__trivia_rounds__<tool>`).

#### Scenario: Conditional question-path tools are not required

- **WHEN** `buildGameSpecs` produces a `<game>:question` spec
- **THEN** `requiredTools` does not include `save_question`, `find_previous_questions`, or `find_previous_subjects`, because some generation paths skip them (predictions skip the dedup gate; staged-pool slots skip `save_question`; `find_previous_subjects` runs only in the image subflow)
- **AND** a flexible game (`game.format?.flexible === true`) omits `post_questions` because a flexible fire may legitimately post zero questions

#### Scenario: Reveal spec lists only the always-called tool

- **WHEN** `buildGameSpecs` produces a `<game>:reveal` spec
- **THEN** `compute_answers` is required because it is the only tool called on every reveal (including an empty batch)
- **AND** `refresh_question_cards`, `end_season`, `settle_question`, and `set_reveal_narrative` are not required because the reveal prompt invokes each only conditionally
- **AND** `submit_answers`, `process_reveal_answers`, and `start_new_season` do not appear (no such tools exist)

#### Scenario: Non-flexible question spec requires get_ideas and post_questions

- **WHEN** `buildGameSpecs` produces the `main:question` spec for a non-flexible game
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__get_ideas", "mcp__trivia_rounds__post_questions"]`
- **AND** it does NOT include `"mcp__trivia_rounds__save_question"` or `"mcp__trivia_rounds__find_previous_questions"`

#### Scenario: Flexible question spec omits post_questions

- **WHEN** `buildGameSpecs` produces the question spec for a game with `format.flexible === true`
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__get_ideas"]`
- **AND** it does NOT include `"mcp__trivia_rounds__post_questions"`

#### Scenario: Reveal spec requires only compute_answers

- **WHEN** `buildGameSpecs` produces the `main:reveal` spec
- **THEN** `requiredTools` equals `["mcp__trivia_rounds__compute_answers"]`
- **AND** it does NOT include `"mcp__trivia_rounds__refresh_question_cards"`, `"mcp__trivia_rounds__end_season"`, `"mcp__trivia_management__settle_question"`, `"mcp__trivia_rounds__set_reveal_narrative"`, `"mcp__trivia_rounds__submit_answers"`, or `"mcp__trivia_rounds__process_reveal_answers"`
- **AND** the list is identical whether or not seasons are enabled for the game

### Requirement: Legacy Trivia Cron Migration

A blocking migration SHALL run at boot to convert pre-existing dispatcher-style trivia cron jobs into `config.trivia.games[]` entries and delete them from `cron-jobs.json`. The migration SHALL be idempotent and safe to run multiple times. It SHALL also move legacy flat-file trivia data into a per-game directory, and SHALL leave inline fat-prompt legacy cron jobs (whose `prompt` does NOT match a dispatcher pattern) untouched.

#### Scenario: Candidate detection

- **WHEN** the migration scans `cron-jobs.json`
- **THEN** a cron job is a candidate iff `plugin === "trivia"` AND `prompt` matches one of the known dispatcher patterns (`"Call send_questions_instructions and follow"` or `"Call process_responses_instructions and follow"`)

#### Scenario: Conversion steps for a candidate pair

- **WHEN** two candidates share the same `channel` (one question + one reveal)
- **THEN** the migration derives a `name` (e.g., `"legacy-<channel>"`, lowercased)
- **AND** appends a `TriviaGame` entry to `config.trivia.games[]` with `channel`, `questionCron`, `revealCron`, and `timezone`
- **AND** deletes both source jobs from `cron-jobs.json`

#### Scenario: Legacy flat-file data moves to a per-game directory

- **WHEN** legacy flat-file trivia data (`data/plugins/trivia/{questions,answers,cheats,seasons}.json`) exists
- **THEN** the migration moves it into `data/plugins/trivia/games/<target>/`
- **AND** the target is, in order: the first newly-created `legacy-<channel>` from this run, else the first pre-existing `config.trivia.games[]` entry, else a fallback `initialgame` entry with placeholder crons and `enabled: false`
- **AND** the full data-move contract is defined by the `trivia-games` capability

#### Scenario: Operators re-create inline legacy jobs

- **WHEN** an inline fat-prompt legacy job fires after the upgrade
- **THEN** it cannot call any game-round tool: the job does not name `trivia:rounds`, so no `mcp__trivia_rounds__*` tool is in its tool list
- **AND** operators delete and re-create such jobs by adding entries to `config.trivia.games[]`

#### Scenario: Dispatcher pair migrates cleanly

- **GIVEN** two cron jobs in channel `C123` with `plugin === "trivia"`, one having `prompt` matching the question dispatcher and `cronExpression: "0 9 * * 1-5"`, the other matching the reveal dispatcher with `cronExpression: "0 15 * * 1-5"`
- **WHEN** the migration runs
- **THEN** `config.trivia.games[]` gains an entry matching `{ name: "legacy-c123", channel: "C123", questionCron: "0 9 * * 1-5", revealCron: "0 15 * * 1-5", timezone: <inherited> }`
- **AND** both source jobs are removed from `cron-jobs.json`

#### Scenario: Inline fat-prompt legacy job is left in place

- **GIVEN** a cron job with `plugin === "trivia"` whose `prompt` is a heavily customized multi-line text (not a known dispatcher pattern)
- **WHEN** the migration runs
- **THEN** the job is NOT migrated
- **AND** the job persists in `cron-jobs.json`
- **AND** on its next scheduled fire, no `mcp__trivia_rounds__*` tool is in its tool list, because its persisted `attachedTopics` does not name `trivia:rounds`
- **AND** the run aborts without writing any per-game data

#### Scenario: Migration is idempotent

- **GIVEN** the migration has run once and converted all candidates
- **WHEN** the migration runs again on the next boot
- **THEN** no candidates are found
- **AND** the migration is a no-op (no writes to either file)

#### Scenario: Unpaired candidate is flagged

- **GIVEN** a single dispatcher-style job in channel `C123` with no matching pair (only a question, no reveal — or vice versa)
- **WHEN** the migration runs
- **THEN** the job is NOT migrated (a `TriviaGame` requires both question and reveal crons)
- **AND** the job continues to fire

### Requirement: Trivia Plugin Self-Disables When Crons Are Off

The trivia plugin's init function SHALL inspect `sdk.capabilities.crons` before any registration. When it is `false`, the plugin SHALL call `sdk.error` once with a reason naming `config.cron.enabled`, then return without calling `sdk.reconcileCronJobs`, `sdk.registerInlineTool`, `sdk.registerToolGroup`, `sdk.registerCronToolGroup`, `sdk.addInlineInstruction`, `sdk.addPluginInstruction`, or `sdk.registerIntegration`.

#### Scenario: Reason text names the config key

- **WHEN** the plugin bows out because crons are disabled
- **THEN** it calls `sdk.error("Trivia requires the cron scheduler. Enable it via \`config.cron.enabled: true\`.")`
- **AND** the user-visible reason text names the config key (`config.cron.enabled`) so an admin reading the Home Tab error banner can fix the misconfiguration without consulting external docs

#### Scenario: Trivia init bows out when crons disabled

- **GIVEN** `config.cron.enabled` is `false`
- **WHEN** the trivia plugin's init runs
- **THEN** the plugin calls `sdk.error` once with the documented reason text
- **AND** the plugin returns
- **AND** no trivia tools or tool groups are registered
- **AND** no trivia instructions are registered
- **AND** no trivia integrations are registered
- **AND** `data/state/cron-jobs.json` is unchanged with respect to trivia entries

#### Scenario: Trivia loads normally when crons enabled

- **GIVEN** `config.cron.enabled` is `true`
- **WHEN** the trivia plugin's init runs
- **THEN** the plugin SHALL NOT call `sdk.error` due to the cron capability
- **AND** all trivia inline tools, tool groups (`trivia:rounds`, `trivia:management`, `trivia:play`), instructions, integrations, and cron specs register

#### Scenario: Plugin status visible to admin

- **GIVEN** `config.cron.enabled` is `false`
- **AND** the trivia plugin has bowed out via `sdk.error`
- **WHEN** an admin opens the Home Tab
- **THEN** the `Status > Plugins` section shows the trivia row with an error banner containing the documented reason text
