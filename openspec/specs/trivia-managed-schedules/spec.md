# trivia-managed-schedules Specification

## Purpose

How the trivia plugin turns `trivia.games` and `trivia.offDays` config into plugin-managed cron schedules: config parsing, the prep, question, reveal and lock specs `buildGameSpecs` emits, off-day propagation, timing warnings, and each spec's `submitResponseMode` and `requiredTools`.

## Requirements

### Requirement: Trivia Games Config Schema

The system SHALL accept an optional `trivia.games: TriviaGame[]` array in `data/config.json`. Each entry declares one trivia game with its own channel and up to four schedules (optional prep + question + reveal + optional lock), with the shape below.

```ts
interface TriviaGame {
  name: string; // unique identifier within games[], used in specKey
  channel: string; // Slack channel ID (C…/G…/D…)
  prepCron?: string; // OPTIONAL cron expression for pre-staging questions
  questionCron: string; // cron expression for question posting
  revealCron: string; // cron expression for answer reveal
  lockCron?: string; // OPTIONAL cron expression for freezing voting on posted questions
  timezone: string; // IANA timezone (e.g., "America/New_York")
}
```

A malformed `prepCron` or `lockCron` SHALL NOT reject the entire game entry: the parser SHALL drop only that field with a logged warning naming the game and the offending value.

#### Scenario: Game entry validation rules

- **WHEN** a games entry is validated
- **THEN** `name` must be a non-empty string and unique within `games[]`
- **AND** `channel` must match `^[CGD][A-Z0-9]+$`
- **AND** `questionCron`, `revealCron`, and (when present) `prepCron` / `lockCron` must parse successfully via `cron-parser`
- **AND** `timezone` must be a non-empty string

#### Scenario: Absent games array is valid

- **GIVEN** `data/config.json` has no `trivia.games` field
- **WHEN** the config is loaded
- **THEN** the parsed config has `trivia.games === undefined`
- **AND** loading succeeds without warnings

#### Scenario: Empty games array is valid

- **GIVEN** `data/config.json` has `trivia.games: []`
- **WHEN** the config is loaded
- **THEN** the parsed config has `trivia.games === []`
- **AND** loading succeeds without warnings

#### Scenario: Game without prepCron parses with no warning

- **GIVEN** a games entry has `questionCron`, `revealCron`, `timezone`, `name`, `channel` set, but no `prepCron`
- **WHEN** the config is loaded
- **THEN** the parsed `TriviaGame` has no `prepCron` field
- **AND** loading succeeds without warnings

#### Scenario: Game with valid prepCron parses

- **GIVEN** a games entry has `prepCron: "30 8 * * *"` alongside the standard fields
- **WHEN** the config is loaded
- **THEN** the parsed `TriviaGame` carries `prepCron: "30 8 * * *"`
- **AND** loading succeeds without warnings

#### Scenario: Malformed prepCron is dropped with a warning

- **GIVEN** a games entry has `prepCron: "not a cron expression"` alongside otherwise-valid fields
- **WHEN** the config is loaded
- **THEN** the parsed `TriviaGame` has no `prepCron` field
- **AND** a structured warning is logged naming the game and the offending value
- **AND** the game still loads with all other fields intact, `questionCron` and `revealCron` validated as usual

#### Scenario: Game without lockCron parses with no warning

- **GIVEN** a games entry has the standard fields set but no `lockCron`
- **WHEN** the config is loaded
- **THEN** the parsed `TriviaGame` has no `lockCron` field
- **AND** loading succeeds without warnings

#### Scenario: Game with valid lockCron parses

- **GIVEN** a games entry has `lockCron: "0 12 * * *"` alongside the standard fields
- **WHEN** the config is loaded
- **THEN** the parsed `TriviaGame` carries `lockCron: "0 12 * * *"`
- **AND** loading succeeds without warnings

#### Scenario: Malformed lockCron is dropped with a warning

- **GIVEN** a games entry has `lockCron: "not a cron expression"` alongside otherwise-valid fields
- **WHEN** the config is loaded
- **THEN** the parsed `TriviaGame` has no `lockCron` field
- **AND** a structured warning is logged naming the game and the offending value
- **AND** the game still loads with all other fields intact

### Requirement: Trivia Plugin Reconciles Schedules From Config

The trivia plugin's init function SHALL read `config.trivia.games[]` on every invocation (boot + every `restartAll`) and call `sdk.reconcileCronJobs("trivia", specs)` with the derived specs. There SHALL be two specs per game: one for question posting (`specKey: "<name>:question"`) and one for answer reveal (`specKey: "<name>:reveal"`). Each spec's `prompt` field SHALL embed the full substantive instructions text (from `scheduledPrompts.ts`), not a thin dispatcher.

#### Scenario: Empty games triggers reconcile with no specs

- **GIVEN** `config.trivia.games` is absent or `[]`
- **WHEN** the trivia plugin's init runs
- **THEN** `sdk.reconcileCronJobs("trivia", [])` is called
- **AND** any pre-existing `plugin === "trivia" && pluginManaged === true` jobs are deleted

#### Scenario: One game produces two specs

- **GIVEN** `config.trivia.games = [{ name: "ops", channel: "C1", questionCron: "0 9 * * 1-5", revealCron: "0 15 * * 1-5", timezone: "America/New_York" }]`
- **WHEN** the trivia plugin's init runs
- **THEN** `sdk.reconcileCronJobs("trivia", specs)` is called with two specs
- **AND** the specs' `specKey` values are `"ops:question"` and `"ops:reveal"` respectively
- **AND** both specs share `channel === "C1"` and `timezone === "America/New_York"`
- **AND** the question spec's `cronExpression === "0 9 * * 1-5"`
- **AND** the reveal spec's `cronExpression === "0 15 * * 1-5"`
- **AND** the question spec's `prompt` includes the boolean and choice path text from `SEND_QUESTIONS_INSTRUCTIONS`
- **AND** the reveal spec's `prompt` matches `PROCESS_REVEAL_INSTRUCTIONS` with `{game}` substituted to `"ops"`

#### Scenario: Multi-game produces 2N specs

- **GIVEN** three games in `config.trivia.games`
- **WHEN** the trivia plugin's init runs
- **THEN** six specs are passed to `reconcileCronJobs` (two per game)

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

### Requirement: warnIfPrepAfterQuestion logs misconfiguration

When both `prepCron` and `questionCron` are valid, `buildGameSpecs` SHALL compute each cron's next fire time in the game's timezone via `CronExpressionParser`. If the prep cron's next fire is strictly AFTER the question cron's next fire on the next matching calendar date, the function SHALL log a structured warning naming the game and the two cron expressions. The specs SHALL still be created — the warning is advisory, not blocking.

#### Scenario: Misconfigured prep fires after question

- **GIVEN** a game with `questionCron: "0 9 * * *"` and `prepCron: "0 18 * * *"` in the same timezone
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** the warning is logged describing the misconfiguration
- **AND** the spec list still contains the prep spec (with the misconfigured cron expression as authored)

### Requirement: Trivia Off-Days Config

The system SHALL accept an optional plugin-level `trivia.offDays: OffDay[]` array in `data/config.json`.

```ts
interface OffDay {
  /** Either YYYY-MM-DD (exact date) or MM-DD (recurring annually). Interpreted in the matching cron job's timezone. */
  date: string;
  /** Human-readable label used in logs and Home Tab display. Required, non-empty. */
  label: string;
}
```

Each `date` SHALL match either `^\d{4}-\d{2}-\d{2}$` (exact date) or `^\d{2}-\d{2}$` (recurring) and SHALL represent a real calendar date; each `label` SHALL be a non-empty string. Invalid entries SHALL be dropped with a logged warning identifying the array index and the failed rule; loading SHALL NOT throw.

#### Scenario: One list shared by every game

- **GIVEN** `trivia.offDays` and several entries in `trivia.games[]`
- **WHEN** the config is loaded
- **THEN** the list applies to every game
- **AND** there is no per-game override

#### Scenario: Out-of-range month is not a real date

- **GIVEN** an entry with `date: "13-01"`
- **WHEN** the config is loaded
- **THEN** the entry is dropped with a warning as not a real calendar date
- **AND** the rest of the config loads normally

#### Scenario: Absent offDays is valid

- **GIVEN** `data/config.json` has no `trivia.offDays` field
- **WHEN** the config is loaded
- **THEN** the parsed config has `trivia.offDays === undefined`
- **AND** loading succeeds without warnings

#### Scenario: Empty offDays is valid

- **GIVEN** `data/config.json` has `trivia.offDays: []`
- **WHEN** the config is loaded
- **THEN** the parsed config has `trivia.offDays === []`
- **AND** loading succeeds without warnings

#### Scenario: Mixed exact + recurring dates parse through

- **GIVEN** `trivia.offDays: [{ date: "12-25", label: "Christmas" }, { date: "2026-04-03", label: "Good Friday 2026" }]`
- **WHEN** the config is loaded
- **THEN** both entries are present in the parsed `trivia.offDays`

#### Scenario: Unparseable date format warns and drops

- **GIVEN** an entry with `date: "December 25"` and `label: "Christmas"`
- **WHEN** the config is loaded
- **THEN** a warning is logged identifying the entry index and the date-format violation
- **AND** the entry is omitted from the parsed `trivia.offDays`

#### Scenario: Invalid calendar date warns and drops

- **GIVEN** an entry with `date: "02-30"` and `label: "Imaginary"`
- **WHEN** the config is loaded
- **THEN** a warning is logged identifying the entry as not a real calendar date
- **AND** the entry is omitted

#### Scenario: Missing label warns and drops

- **GIVEN** an entry with `date: "12-25"` and no `label` field (or empty-string `label`)
- **WHEN** the config is loaded
- **THEN** a warning is logged identifying the missing label
- **AND** the entry is omitted

#### Scenario: Valid entries are kept when other entries are invalid

- **GIVEN** `trivia.offDays: [{ date: "12-25", label: "Christmas" }, { date: "bogus", label: "x" }]`
- **WHEN** the config is loaded
- **THEN** the Christmas entry is present in the parsed `trivia.offDays`
- **AND** the `"bogus"` entry is dropped with a warning

### Requirement: Off-Days Propagation Through Game Specs

`buildGameSpecs(games, seasonsEnabled, offDays?)` SHALL accept an `offDays` parameter and propagate it into every emitted spec's `skipDates` field. The trivia plugin's init SHALL read `config.trivia.offDays` and pass it to `buildGameSpecs`.

When `offDays` is absent or empty, the emitted specs SHALL omit the `skipDates` field entirely (no empty-array writes).

#### Scenario: offDays propagates into every spec

- **GIVEN** `config.trivia.games` with two entries and `config.trivia.offDays: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** `buildGameSpecs` runs
- **THEN** all four emitted specs (two games × question + reveal) have `skipDates: [{ date: "12-25", label: "Christmas" }]`

#### Scenario: Absent offDays yields specs without skipDates

- **GIVEN** `config.trivia.games` with one entry and no `config.trivia.offDays`
- **WHEN** `buildGameSpecs` runs
- **THEN** both emitted specs have `skipDates === undefined` (the field is not present in the spec object)

#### Scenario: Updating offDays re-reconciles in place

- **GIVEN** a plugin-managed trivia cron job with `skipDates: [{ date: "12-25", label: "Christmas" }]`
- **WHEN** `config.trivia.offDays` is edited to `[{ date: "12-25", label: "Christmas" }, { date: "01-01", label: "New Year's Day" }]` and the trivia plugin re-runs reconcile
- **THEN** the same job now has both entries in `skipDates`
- **AND** the job's `id`, `runs[]`, and `enabled` are preserved

### Requirement: Reveal-Before-Question Warning

When constructing specs for a game, the trivia plugin SHALL compare the next-fire times of `questionCron` and `revealCron` in the game's `timezone`. If, for any matching day-of-week, the reveal would fire on the same date earlier than the question, the plugin SHALL log a warning identifying the game by `name`. The plugin SHALL still produce the specs (the warning does not block reconcile).

#### Scenario: Inverted timing logs a warning

- **GIVEN** a game with `questionCron: "0 15 * * 1-5"` and `revealCron: "0 9 * * 1-5"` (reveal at 9am, question at 3pm)
- **WHEN** the trivia plugin reconciles
- **THEN** a warning is logged identifying the game's `name` and the inversion
- **AND** both specs are still passed to `reconcileCronJobs`

#### Scenario: Correct ordering does not warn

- **GIVEN** a game with `questionCron: "0 9 * * 1-5"` and `revealCron: "0 15 * * 1-5"`
- **WHEN** the trivia plugin reconciles
- **THEN** no warning is logged

### Requirement: Question Spec Declares submitResponseMode "skipped"

For every game emitted by `buildGameSpecs`, the question spec (`<name>:question`) SHALL set `submitResponseMode: "skipped"`. The reveal spec (`<name>:reveal`) SHALL leave `submitResponseMode` unset.

#### Scenario: Skipped mode prevents a duplicate question post

- **GIVEN** a question run, whose actual deliverable is produced by `post_questions` (a plugin-owned MCP tool that posts the Slack message and stamps `postedAt`/`messageLink` on the question record)
- **WHEN** Claude ends the run with `submit_response`, which is purely the run terminator
- **THEN** the `"skipped"` mode constrains its schema to `{ skip_response: true }`
- **AND** Claude cannot accidentally deliver a stray confirmation message that would duplicate the real question post

#### Scenario: Reveal run delivers normally

- **GIVEN** a reveal run, which renders an actual user-facing message (the answer reveal with leaderboard)
- **WHEN** Claude calls `submit_response`
- **THEN** the run remains under the default auto-derivation rules and `submit_response` accepts a normal delivery

#### Scenario: Question spec has submitResponseMode "skipped"

- **GIVEN** any game in `config.trivia.games[]` with `enabled !== false`
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** the returned `<game.name>:question` spec has `submitResponseMode === "skipped"`

#### Scenario: Reveal spec leaves submitResponseMode unset

- **GIVEN** any game in `config.trivia.games[]` with `enabled !== false`
- **WHEN** `buildGameSpecs([game])` is called
- **THEN** the returned `<game.name>:reveal` spec has `submitResponseMode === undefined`

#### Scenario: Disabled games emit no specs (including no submitResponseMode declarations)

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** `buildGameSpecs(games)` is called
- **THEN** no specs are emitted for `retired` (neither question nor reveal)
- **AND** no `submitResponseMode` declarations leak through for disabled games

#### Scenario: reconcileCronJobs propagates submitResponseMode to persisted jobs

- **GIVEN** `buildGameSpecs` emits a question spec with `submitResponseMode: "skipped"`
- **WHEN** the trivia plugin calls `sdk.reconcileCronJobs("trivia", specs)`
- **THEN** the resulting persisted cron job carries `submitResponseMode: "skipped"`
- **AND** subsequent runs of that cron use the skipped-only `submit_response` schema (see the `submit-response-mode` capability)

### Requirement: Required Tools Are Limited To Always-Called Tools

A cron spec's `requiredTools` array SHALL contain ONLY tools that are invoked on 100% of valid runs of that spec. `requiredTools` is the must-call gate only; it does NOT restrict which tools are available to the run. Each game's lists SHALL be resolved at spec-build time by `buildGameSpecs` from the static `TriviaGame`, not re-evaluated per fire.

#### Scenario: A conditional tool would force a spurious call

- **GIVEN** the `submit_response` required-tools gate force-calls every listed tool before accepting termination (its rejection message instructs Claude to call any not-yet-called tool)
- **WHEN** a *conditional* tool — one the prompt invokes only sometimes (e.g. only for predictions, only on the season's last fire, only for image questions, only when fresh material exists) — is listed
- **THEN** the gate forces a spurious or state-mutating call on the runs where the tool does not apply
- **AND** such a tool is therefore not listed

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
