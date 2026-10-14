# trivia-games Specification

## Purpose

Per-game data isolation for the trivia plugin. Games are declarative — defined in `config.trivia.games[]` and reconciled into cron jobs by `buildGameSpecs` on every plugin load — so admins manage the lifecycle by editing config (no `create_game` / `delete_game` MCP tools). Each game owns its own directory under `data/plugins/trivia/games/<name>/` for questions, answers, cheats, and seasons. Categories and users stay global. Every per-game tool takes a required `game: string` argument validated against the registry.
## Requirements
### Requirement: Games registry lives in config

The Trivia plugin SHALL treat `config.trivia.games[]` (defined in `src/config.ts`) as the authoritative registry of trivia games, re-read it on every plugin load (every app boot and config reload), and reconcile cron specs via `sdk.reconcileCronJobs("trivia", ...)`. Game lifecycle (create / rename / delete) SHALL be admin-edited config with no MCP tools for these operations. Each entry SHALL have the shape:

```
{
  name: string,            // unique within games[]; matches ^[a-z0-9-]+$; length 1–32
  channel: string,         // Slack channel ID where this game's scheduled posts live
  prepCron?: string,       // OPTIONAL cron expression for pre-staging questions; channelless when emitted
  questionCron: string,    // cron expression for the daily question
  revealCron: string,      // cron expression for the daily reveal
  timezone: string,        // IANA timezone
  enabled?: boolean        // defaults to true; when false, see "Disabled games" below
}
```

#### Scenario: Plugin loads games from config

- **GIVEN** `config.trivia.games[]` contains `[{ name: "main", channel: "C123", questionCron: "0 9 * * *", revealCron: "0 17 * * *", timezone: "America/New_York" }]`
- **WHEN** the trivia plugin loads
- **THEN** `sdk.reconcileCronJobs("trivia", specs)` is invoked with two cron specs (`main:question`, `main:reveal`) whose prompts reference `game: "main"`
- **AND** with `prepCron` absent, the two-spec behavior is retained

#### Scenario: Plugin loads game with prepCron

- **GIVEN** `config.trivia.games[0] = { name: "main", channel: "C123", prepCron: "30 8 * * *", questionCron: "0 9 * * *", revealCron: "0 17 * * *", timezone: "America/New_York" }`
- **WHEN** the trivia plugin loads
- **THEN** `sdk.reconcileCronJobs("trivia", specs)` is invoked with three cron specs (`main:prep`, `main:question`, `main:reveal`) — the third `<name>:prep` spec is emitted in addition to `<name>:question` and `<name>:reveal`
- **AND** the `main:prep` spec is channelless and has a `requiredTools` list that excludes `post_questions`

#### Scenario: Empty games list is supported

- **GIVEN** `config.trivia.games[]` is absent or empty
- **WHEN** the trivia plugin loads
- **THEN** `sdk.reconcileCronJobs("trivia", [])` is invoked (empty spec list — clears any prior plugin-managed trivia cron jobs)

#### Scenario: Malformed prepCron drops the field

- **GIVEN** `config.trivia.games[0].prepCron = "garbage"`
- **WHEN** the games parser runs (it validates `prepCron` as a cron expression at parse time)
- **THEN** the parsed `TriviaGame` has no `prepCron` field
- **AND** a structured warning is logged naming the game name and the offending value
- **AND** the game still loads with its other fields preserved
- **AND** the plugin emits two specs (no prep) for that game

### Requirement: Name format validation

The `parseTriviaGames` function SHALL reject entries whose `name` does not match `^[a-z0-9-]+$` OR whose `name` length is outside 1–32 chars (inclusive). Rejected entries SHALL be dropped from the parsed result with a logged warning that names the index and the violating value. The existing rejections (non-object entry, missing/non-string name, duplicate name, invalid channel/cron/timezone) SHALL be preserved.

#### Scenario: Valid name accepted

- **WHEN** `parseTriviaGames` parses an entry with `name: "main"`, `name: "staging-feature-x"`, or `name: "test-2026"`
- **THEN** the name passes format validation and the entry is included in the result

#### Scenario: Uppercase rejected

- **GIVEN** an entry with `name: "Main"` or `name: "MAIN"`
- **WHEN** `parseTriviaGames` runs
- **THEN** the entry is dropped from the result
- **AND** a warning is logged identifying the index and the invalid name

#### Scenario: Whitespace rejected

- **GIVEN** an entry with `name: "has spaces"`
- **WHEN** `parseTriviaGames` runs
- **THEN** the entry is dropped from the result with a warning

#### Scenario: Over 32 chars rejected

- **GIVEN** an entry with `name` 33 characters long
- **WHEN** `parseTriviaGames` runs
- **THEN** the entry is dropped from the result with a warning

#### Scenario: Path-traversal characters rejected

- **GIVEN** an entry with `name: "../etc"` or `name: "a/b"`
- **WHEN** `parseTriviaGames` runs
- **THEN** the entry is dropped from the result with a warning

#### Scenario: Existing rejections preserved

- **GIVEN** an entry with duplicate `name` or invalid `channel` / `questionCron` / `revealCron` / `timezone`
- **WHEN** `parseTriviaGames` runs
- **THEN** the entry is dropped with a warning (existing behavior unchanged)

### Requirement: Enabled flag

The `parseTriviaGames` function SHALL accept an optional `enabled: boolean` field on each entry, defaulting to `true` when absent and dropping the entry with a warning when it is non-boolean. A game with `enabled: false` SHALL get no cron jobs from `buildGameSpecs`, SHALL refuse per-game writes with a structured "game is disabled" error, SHALL allow per-game reads (frozen-archive semantics), and SHALL be hidden from `list_games` by default.

#### Scenario: Enabled defaults and malformed values

- **WHEN** `parseTriviaGames` parses an entry with no `enabled` field
- **THEN** the parsed entry has `enabled: true`
- **AND** an entry whose `enabled` is present but non-boolean is dropped with a warning, consistent with the parser's drop-on-invalid policy

#### Scenario: Disabled game write and read tool sets

- **GIVEN** a game entry with `enabled: false`
- **WHEN** a per-game write tool (`save_question`, `submit_answers`, `save_cheating`, `upsert_season`, `delete_season`) is invoked with that game's `name`
- **THEN** it returns a structured "game is disabled" error
- **AND** a per-game read tool (`get_question_history`, `retrieve_scores`, `list_seasons`, `check_season_status`, `get_ideas`) invoked with that `name` succeeds
- **AND** `find_previous_questions`, which is cross-game by default, succeeds when its `games` argument names the disabled entry

#### Scenario: list_games hides disabled games by default

- **GIVEN** a game entry with `enabled: false`
- **WHEN** `list_games` is invoked without arguments
- **THEN** the entry is excluded from the response
- **AND** passing `includeDisabled: true` surfaces it

#### Scenario: Disabled game omitted from cron reconcile

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** the trivia plugin loads
- **THEN** the reconcile spec list does NOT include `retired:question` or `retired:reveal`

#### Scenario: Disabled game refuses writes

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** `save_question` is invoked with `game: "retired"` and otherwise-valid args
- **THEN** the tool returns a structured "game is disabled" error
- **AND** no file is created or modified

#### Scenario: Disabled game allows reads

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **AND** `data/plugins/trivia/games/retired/questions.json` contains historical entries
- **WHEN** `find_previous_questions` is invoked with `games: ["retired"], keywords: ["..."]`
- **THEN** the tool succeeds and returns matching entries

### Requirement: Per-game data directory layout

For every entry in `config.trivia.games[]`, the Trivia plugin SHALL store that game's per-game data files under `data/plugins/trivia/games/<name>/` with the file names `questions.json`, `answers.json`, `cheats.json`, and (when `trivia.seasons.enabled`) `seasons.json`. These four files SHALL be the sole storage for that game's questions, answers, cheat reports, and season timeline.

#### Scenario: Game data stays in its own directory

- **WHEN** a trivia tool reads or writes per-game data
- **THEN** cross-game reads and writes from one game's directory to another are forbidden
- **AND** `data/plugins/trivia/categories.json` and `data/plugins/trivia/users.json` SHALL remain at the trivia root and SHALL be global — shared by every game

#### Scenario: Writes to one game do not appear in another's reads

- **GIVEN** `config.trivia.games[]` contains two entries: `main` and `sandbox`
- **WHEN** `save_question` is called with `game: "sandbox"` and a valid payload
- **THEN** the question is appended to `data/plugins/trivia/games/sandbox/questions.json`
- **AND** the question does NOT appear in `data/plugins/trivia/games/main/questions.json`
- **AND** `find_previous_questions` called with `games: ["main"]` does NOT return the sandbox question

#### Scenario: Categories and users are shared across games

- **GIVEN** `data/plugins/trivia/categories.json` contains `["Science", "History"]`
- **AND** `data/plugins/trivia/users.json` contains `U123` with `cheatAttempts: 2`
- **WHEN** `save_question(game: "sandbox", ...)` reads category validation
- **THEN** the call reads from the root-level `categories.json` (not a per-game copy)
- **AND** `save_cheating(game: "sandbox", cheaterUserId: "U123", ...)` increments `cheatAttempts` to `3` on the root-level `users.json`

#### Scenario: First write creates the game directory and file lazily

- **GIVEN** `config.trivia.games[]` contains `{ name: "newgame", enabled: true, ... }`
- **AND** `data/plugins/trivia/games/newgame/` does NOT yet exist
- **WHEN** `save_question` is invoked with `game: "newgame"` and a valid payload
- **THEN** `data/plugins/trivia/games/newgame/questions.json` is created with the new question
- **AND** the parent directory is created if missing

### Requirement: Universal `game` argument on per-game tools

Every Trivia plugin MCP tool that reads or writes per-game data — EXCEPT `find_previous_questions`, which is cross-game by default and accepts an optional `games: string[]` per its own capability — SHALL accept a required `game: string` argument. Each such tool SHALL, on every invocation, resolve the name against `config.trivia.games[]`.

#### Scenario: Known game routes I/O to its directory

- **WHEN** a per-game tool is called with a `game` that names an entry and is not refused as disabled
- **THEN** all per-game I/O is routed through `data/plugins/trivia/games/<name>/`
- **AND** a `game` that matches no entry's `name` returns a structured "unknown game" error

#### Scenario: Disabled game rejects write tools

- **WHEN** a per-game tool is called with a `game` whose matching entry has `enabled: false`
- **THEN** the tool returns a structured "game is disabled" error if it is a write tool (per the "Enabled flag" requirement above)

#### Scenario: Per-game tool list

- **WHEN** the per-game tools are enumerated
- **THEN** the single-`game`-arg per-game tools SHALL be: `get_ideas`, `save_question`, `get_question_history`, `submit_answers`, `retrieve_scores`, `save_cheating`
- **AND** when `trivia.seasons.enabled` is `true`, additionally: `check_season_status`, `upsert_season`, `delete_season`, `list_seasons`

#### Scenario: find_previous_questions resolves each games entry

- **WHEN** `find_previous_questions` is called with its optional `games: string[]` array
- **THEN** it resolves each entry the same way (unknown-name rejection + disabled-allowed read semantics)

#### Scenario: Unknown game rejected

- **GIVEN** `config.trivia.games[]` contains only `{ name: "main", ... }`
- **WHEN** `save_question` is called with `game: "ghost"` and otherwise-valid args
- **THEN** the tool returns a structured "unknown game" error
- **AND** no I/O occurs against any `games/*/` directory

#### Scenario: Unknown name in find_previous_questions games array rejected

- **GIVEN** `config.trivia.games[]` contains only `{ name: "main", ... }`
- **WHEN** `find_previous_questions` is called with `games: ["ghost"]`
- **THEN** the tool returns a structured "unknown game" error citing `"ghost"`
- **AND** no I/O occurs against any `games/*/` directory

#### Scenario: Missing game argument rejected by Zod

- **WHEN** any per-game tool is called without a `game` argument
- **THEN** Zod schema validation fails before any handler logic runs

### Requirement: list_games tool

The Trivia plugin SHALL expose a `list_games` MCP tool gated to the `member` role that returns the list of games from `config.trivia.games[]` AND the workspace tier of the cascading axis configuration so admins can audit every tier without reading `config.json` by hand. The tool SHALL accept one optional argument:

- `includeDisabled` (boolean, optional, default `false`) — when `true`, entries with `enabled: false` are included in the response.

The tool SHALL return:

```
{
  games: Array<{
    name: string,
    channel: string,
    timezone: string,
    enabled: boolean,
    questionCron: string,
    revealCron: string
  }>,
  workspaceDefaults: {
    answersFormat?: TriviaAnswersFormatWeights,
    questionType?: TriviaQuestionTypeWeights,
    freeformAnswerShape?: TriviaFreeformAnswerShapeWeights,
    contexts?: TriviaContextEntry[],
    difficulty?: TriviaDifficultyConfig,
    difficultyRatio?: TriviaDifficultyRatioConfig,
    choices?: TriviaChoicesConfig,
    seasons?: { enabled: boolean, prompt: string },
    offDays?: OffDay[]
  },
  total: number
}
```

#### Scenario: list_games returns games and workspace defaults

- **WHEN** a `member`+ user calls `list_games` with no arguments
- **THEN** the response includes a `games` array (each entry carrying `name`, `channel`, `timezone`, `enabled`, `questionCron`, `revealCron`), a `workspaceDefaults` object, and a `total` count
- **AND** entries with `enabled: false` are excluded unless `includeDisabled: true` is passed

### Requirement: list_games surfaces plugin-managed cron job UUIDs

The Trivia plugin's `list_games` tool SHALL include, per game entry, the optional cron job UUID fields `questionJobId`, `revealJobId`, and `prepJobId` (jobs with `specKey` `"<game>:question"`, `"<game>:reveal"`, `"<game>:prep"`) so admins can act on those jobs without a separate `list_scheduled_messages` lookup. Each field SHALL be present IF AND ONLY IF the SDK lookup for its plugin-owned cron job resolves to a job.

#### Scenario: Admin acts on a surfaced job ID

- **WHEN** an admin reads a game's `questionJobId` from `list_games`
- **THEN** they can pass it directly to a job action (e.g., `run_scheduled_message_now({id})`)

#### Scenario: Job IDs resolved through one batched SDK query

- **WHEN** `list_games` resolves job IDs
- **THEN** it matches jobs on `plugin === "trivia"` AND `specKey === "<game>:<slot>"` via the plugin SDK, not by reading `data/state/cron-jobs.json` directly
- **AND** it uses a single SDK query for all trivia plugin-managed jobs, indexed in-memory by `specKey`, rather than one lookup per game per slot

#### Scenario: Question and reveal IDs surface for an enabled game

- **GIVEN** a game `daily` with `questionCron: "0 9 * * 1-5"` and `revealCron: "0 15 * * 1-5"` (no `prepCron`)
- **AND** the trivia plugin has reconciled cron jobs for it
- **WHEN** `list_games` is called
- **THEN** the `daily` entry includes `questionJobId` matching the registered job's UUID
- **AND** the entry includes `revealJobId` matching the registered job's UUID
- **AND** the entry does NOT include `prepJobId`

#### Scenario: Prep ID surfaces when prepCron is set

- **GIVEN** a game `daily` with `questionCron`, `revealCron`, AND `prepCron: "45 8 * * 1-5"` set
- **AND** the trivia plugin has reconciled cron jobs for all three slots
- **WHEN** `list_games` is called
- **THEN** the `daily` entry includes `prepJobId` matching the registered prep job's UUID (`prepJobId` is present only when the game has `prepCron` set)
- **AND** the entry includes `questionJobId` and `revealJobId`

#### Scenario: IDs omitted when reconcile has not yet run

- **GIVEN** a game `daily` exists in `config.trivia.games[]`
- **AND** the SDK lookup for `{plugin: "trivia", specKey: "daily:question"}` returns no job (e.g., transient state between config save and reconcile)
- **WHEN** `list_games` is called
- **THEN** the `daily` entry does NOT include `questionJobId`
- **AND** the call SHALL NOT error

#### Scenario: Disabled games still surface IDs when requested

- **GIVEN** a game `retired` with `enabled: false` whose cron jobs are still registered
- **WHEN** `list_games` is called with `includeDisabled: true`
- **THEN** the `retired` entry surfaces `questionJobId`, `revealJobId`, and (if `prepCron` is set) `prepJobId`

Entries SHALL be returned in their config order. The previously-excluded `questionCron` and `revealCron` fields SHALL now be included on every game entry to support configuration audits.

The `workspaceDefaults` block SHALL surface workspace-tier configuration from `config.trivia.*`. Each field SHALL be present in `workspaceDefaults` IF AND ONLY IF `config.trivia` carries an explicit value for it (e.g. `freeformAnswerShape` appears only when `config.trivia.freeformAnswerShape` is set in the loaded config). Absent fields signal that the workspace relies on the built-in cascade default. The block is included unconditionally on every response (possibly as `{}`) so callers can distinguish "workspace had no overrides" from "we forgot to ask".

The tool's description SHALL explicitly state the cascade rule (slot → season → workspace → built-in default) and point Claude at `list_seasons` for the slot + season tiers, so the response can be reasoned about without out-of-band knowledge.

#### Scenario: Default response excludes disabled games

- **GIVEN** `config.trivia.games[]` contains `main` (enabled) and `retired` (`enabled: false`)
- **WHEN** `list_games` is called with no arguments
- **THEN** the response contains exactly one entry with `name: "main"`
- **AND** `total` is 1

#### Scenario: includeDisabled returns the full registry

- **GIVEN** `config.trivia.games[]` contains `main` (enabled) and `retired` (`enabled: false`)
- **WHEN** `list_games` is called with `includeDisabled: true`
- **THEN** the response contains both entries
- **AND** `total` is 2

#### Scenario: Cron expressions and timezone are surfaced per game

- **GIVEN** a game `main` configured with `questionCron: "0 9 * * MON-FRI"` and `revealCron: "0 17 * * MON-FRI"` in `America/Toronto`
- **WHEN** `list_games` is called
- **THEN** the `main` entry's `questionCron` is `"0 9 * * MON-FRI"`
- **AND** the entry's `revealCron` is `"0 17 * * MON-FRI"`
- **AND** the entry's `timezone` is `"America/Toronto"`

#### Scenario: Workspace defaults surface every set axis

- **GIVEN** `config.trivia` has `answersFormat: { boolean: 2, choice: 1, freeform: 0 }` and `freeformAnswerShape: { name: 3, place: 1, phrase: 1, title: 1, date: 0, number: 0, other: 1 }` and `seasons: { enabled: true, prompt: "Monthly" }` but no `questionType`, `contexts`, `difficulty`, or `offDays`
- **WHEN** `list_games` is called
- **THEN** `workspaceDefaults.answersFormat` matches the stored value
- **AND** `workspaceDefaults.freeformAnswerShape` matches the stored value
- **AND** `workspaceDefaults.seasons` matches the stored value
- **AND** `workspaceDefaults.questionType` is absent
- **AND** `workspaceDefaults.contexts` is absent
- **AND** `workspaceDefaults.difficulty` is absent
- **AND** `workspaceDefaults.offDays` is absent

#### Scenario: Empty workspace defaults still present in response

- **GIVEN** `config.trivia` has no axis configuration set at all (only `games` populated)
- **WHEN** `list_games` is called
- **THEN** the response includes a `workspaceDefaults` key
- **AND** `workspaceDefaults` is `{}` (empty object)

#### Scenario: Empty config returns empty array

- **GIVEN** `config.trivia.games[]` is absent or empty
- **WHEN** `list_games` is called
- **THEN** the response is `{ games: [], workspaceDefaults: {...}, total: 0 }` (workspaceDefaults still reflects workspace tier)

#### Scenario: Tool is gated to member

- **WHEN** a session's user has role `member` or higher
- **THEN** `list_games` appears in the session's MCP catalog

### Requirement: list_games surfaces prepCron

The `list_games` MCP tool SHALL include `prepCron` per-entry in its response when the corresponding `TriviaGame` has `prepCron` set. When the game has no `prepCron`, the field SHALL be omitted from that entry's response (not emitted as `null` or empty string).

#### Scenario: prepCron appears in list_games output

- **GIVEN** `config.trivia.games[0]` has `prepCron: "30 8 * * *"`
- **WHEN** `list_games` is called
- **THEN** the response entry for that game includes `prepCron: "30 8 * * *"` alongside `questionCron`, `revealCron`, `timezone`, and `channel`

#### Scenario: list_games omits prepCron when unset

- **GIVEN** `config.trivia.games[0]` has no `prepCron` field
- **WHEN** `list_games` is called
- **THEN** the response entry for that game does NOT include `prepCron` (not `null`, not empty string — absent)

### Requirement: upsert_game accepts prepCron

The `upsert_game` MCP tool SHALL accept an optional `prepCron: string` argument. When supplied, the tool SHALL validate it as a cron expression in the game's `timezone` and persist it on the game entry. When omitted, the existing field on the game (if any) SHALL be preserved unchanged.

Removing a previously-set `prepCron` SHALL be supported via an explicit empty string or null sentinel value (consistent with how other optional fields are cleared in `upsert_game`).

#### Scenario: upsert_game adds prepCron to an existing game

- **GIVEN** game `main` exists with no `prepCron`
- **WHEN** `upsert_game({ name: "main", prepCron: "30 8 * * *" })` is called
- **THEN** the game's `prepCron` field is set to `"30 8 * * *"`
- **AND** the next plugin reconcile emits three specs for `main` (prep, question, reveal)

#### Scenario: upsert_game rejects invalid prepCron

- **GIVEN** an admin calls `upsert_game({ name: "main", prepCron: "not a cron" })`
- **WHEN** the tool validates the input
- **THEN** the tool returns a validation error citing the invalid cron expression
- **AND** the game's `prepCron` field is unchanged

### Requirement: list_games surfaces lockCron

The `list_games` MCP tool SHALL include `lockCron` per-entry in its response when the corresponding `TriviaGame` has `lockCron` set. When the game has no `lockCron`, the field SHALL be omitted from that entry's response (not emitted as `null` or empty string).

#### Scenario: lockCron appears in list_games output

- **GIVEN** `config.trivia.games[0]` has `lockCron: "0 12 * * *"`
- **WHEN** `list_games` is called
- **THEN** the response entry for that game includes `lockCron: "0 12 * * *"` alongside `questionCron`, `revealCron`, `timezone`, and `channel`

#### Scenario: list_games omits lockCron when unset

- **GIVEN** `config.trivia.games[0]` has no `lockCron` field
- **WHEN** `list_games` is called
- **THEN** the response entry for that game does NOT include `lockCron` (not `null`, not empty string — absent)

### Requirement: upsert_game accepts lockCron

The `upsert_game` MCP tool SHALL accept an optional `lockCron: string` argument. When supplied, the tool SHALL validate it as a cron expression in the game's `timezone` and persist it on the game entry. When omitted, the existing field on the game (if any) SHALL be preserved unchanged. Removing a previously-set `lockCron` SHALL be supported via an explicit empty string or null sentinel value (consistent with how other optional fields are cleared in `upsert_game`).

#### Scenario: upsert_game adds lockCron to an existing game

- **GIVEN** game `main` exists with no `lockCron`
- **WHEN** `upsert_game({ name: "main", lockCron: "0 12 * * *" })` is called
- **THEN** the game's `lockCron` field is set to `"0 12 * * *"`
- **AND** the next plugin reconcile emits a `main:lock` spec

#### Scenario: upsert_game rejects invalid lockCron

- **GIVEN** an admin calls `upsert_game({ name: "main", lockCron: "not a cron" })`
- **WHEN** the tool validates the input
- **THEN** the tool returns a validation error citing the invalid cron expression
- **AND** the game's `lockCron` field is unchanged

#### Scenario: upsert_game clears lockCron via sentinel

- **GIVEN** game `main` has `lockCron: "0 12 * * *"`
- **WHEN** `upsert_game({ name: "main", lockCron: null })` is called (or empty-string sentinel)
- **THEN** the game's `lockCron` field is removed
- **AND** the next plugin reconcile emits no `main:lock` spec

### Requirement: Management instruction documents prepCron derivation

The trivia management admin instruction SHALL document `prepCron` semantics: the default convention of 30 minutes before `questionCron`, concrete cron-shift examples, the midnight-crossing edge case, the failure-mode guarantee (when prep fails or no `prepCron` is configured, the question cron inline-generates everything), and that the bot does NOT derive `prepCron` automatically.

#### Scenario: Instruction covers cron shifts and midnight crossing

- **WHEN** an admin reads the trivia management admin instruction
- **THEN** it gives concrete cron-shift examples for the most common patterns (daily `M H * * *`, weekdays `M H * * 1-5`, weekly `M H * * D`)
- **AND** it explains how to handle the midnight-crossing edge case (warn the admin, suggest a non-midnight `questionCron`, or accept the previous-day fire)

#### Scenario: Admin sets up new game without specifying prepCron

- **GIVEN** an admin invokes the trivia game setup flow via Claude DM without supplying a `prepCron`
- **WHEN** Claude reasons through the management instruction
- **THEN** Claude proposes a `prepCron` 30 minutes before the admin's chosen `questionCron`, at game-setup time via reasoning
- **AND** Claude explains the trade-offs (latency margin, topical freshness) so the admin can adjust
- **AND** the admin can accept, override with a different value, or decline prep entirely

### Requirement: difficultyRatio axis at workspace and per-game tiers

The Trivia plugin's runtime configuration SHALL accept an optional per-format `difficultyRatio` axis at the workspace tier (`config.trivia.difficultyRatio`) and the per-game tier (`config.trivia.games[i].difficultyRatio`), resolved through the cascade slot → season → game → workspace → built-in default with **whole-object replace per tier**.

```
TriviaDifficultyRatioConfig = Partial<Record<
  "boolean" | "choice" | "freeform",
  Record<"easy" | "medium" | "hard", number>
>>
```

#### Scenario: Inner weight map validation

- **WHEN** the config is loaded
- **THEN** each per-format bucket weight map (the inner `{ easy, medium, hard }`) is validated as non-negative integers with at least one strictly positive entry, and unknown keys are rejected
- **AND** missing keys are tolerated and normalized to weight `0` (the weighted-axis validator pattern used by `answersFormat` / `questionType` / `freeformAnswerShape`), so `{ easy: 1, medium: 1 }` means "never roll Hard" without an explicit `hard: 0`
- **AND** an empty inner map (`{}`) and an all-zeros inner map are rejected because neither has a strictly positive entry

#### Scenario: Whole-object replace per tier

- **WHEN** `difficultyRatio` is resolved for a queried format
- **THEN** the first tier that supplies a complete `{ easy, medium, hard }` weight map for that format wins
- **AND** lower tiers do NOT contribute partial values into the resolved triple

#### Scenario: Built-in per-format defaults

- **GIVEN** no tier sets `difficultyRatio` for the queried format
- **WHEN** it is resolved
- **THEN** `boolean` and `choice` resolve to `{ easy: 3, medium: 6, hard: 1 }` (a 30%/60%/10% distribution)
- **AND** `freeform` resolves to `{ easy: 5, medium: 4, hard: 1 }`, skewing easier in tandem with the easier `DEFAULT_DIFFICULTY_RANGES.freeform` band

#### Scenario: Workspace difficultyRatio surfaces via list_games

- **GIVEN** `config.trivia.difficultyRatio` is `{ boolean: { easy: 1, medium: 1, hard: 1 }, freeform: { easy: 5, medium: 4, hard: 1 } }` (and `choice` is absent)
- **WHEN** `list_games` is called
- **THEN** `workspaceDefaults.difficultyRatio` matches the stored object exactly, including the absence of the `choice` key (the `list_games` tool surfaces it IF AND ONLY IF `config.trivia.difficultyRatio` is set in the loaded config)

#### Scenario: Workspace difficultyRatio absent when not configured

- **GIVEN** `config.trivia` has no `difficultyRatio` field set
- **WHEN** `list_games` is called
- **THEN** `workspaceDefaults.difficultyRatio` is absent from the response, signalling the workspace relies on the cascade default

#### Scenario: Inner weight map with all-zero weights rejected at load

- **GIVEN** a config file with `trivia.difficultyRatio.boolean = { easy: 0, medium: 0, hard: 0 }`
- **WHEN** the config is loaded
- **THEN** validation fails with a structured error indicating the inner map must have at least one strictly positive weight

#### Scenario: Inner weight map with unknown bucket key rejected at load

- **GIVEN** a config file with `trivia.difficultyRatio.choice = { easy: 1, hard: 1, impossible: 1 }`
- **WHEN** the config is loaded
- **THEN** validation fails with a structured error naming `impossible` as an unknown bucket (allowed: `easy`, `medium`, `hard`)

#### Scenario: Per-game difficultyRatio overrides workspace tier

- **GIVEN** `config.trivia.difficultyRatio.boolean` is `{ easy: 1, medium: 1, hard: 1 }`
- **AND** `config.trivia.games[0].name === "main"` and `config.trivia.games[0].difficultyRatio.boolean` is `{ easy: 0, medium: 1, hard: 0 }`
- **WHEN** `get_ideas(game: "main")` is invoked many times with `suggestedAnswersFormat` resolving to `"boolean"` and no season-tier override
- **THEN** every invocation produces `suggestedDifficulty = "Medium"`

### Requirement: Channel→game inference for reactive sessions

The Trivia plugin SHALL provide a `resolveGameFromChannel(channelId: string)` helper that returns the unique `name` from `config.trivia.games[]` whose `channel` equals `channelId`, or `null` if no entry matches; `enabled: false` entries SHALL NOT match. The `triviaCheckInstruction` SHALL direct Claude, in reactive sessions, to determine the game from the session's channel before any per-game trivia tool call.

#### Scenario: Reactive session infers the game from its channel

- **GIVEN** a reactive session (DM / mention / reaction trigger — NOT a scheduled cron run, which already knows its game from the spec)
- **WHEN** Claude is about to call a per-game trivia tool
- **THEN** the `triviaCheckInstruction` directs Claude to resolve the channel ID from session context and use it to determine the game
- **AND** when the inference returns `null`, Claude surfaces a clear "no trivia game is configured for this channel" error rather than guessing a game name or calling tools without a `game` arg

#### Scenario: Channel matches a configured game

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", channel: "C123", enabled: true, ... }`
- **WHEN** `resolveGameFromChannel("C123")` is called
- **THEN** the helper returns `"main"`

#### Scenario: Channel matches a disabled game

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", channel: "C456", enabled: false, ... }`
- **WHEN** `resolveGameFromChannel("C456")` is called
- **THEN** the helper returns `null` (a disabled game's channel is treated as unconfigured for reactive purposes)

#### Scenario: Unconfigured channel returns null

- **GIVEN** `config.trivia.games[]` has no entry with `channel: "C999"`
- **WHEN** `resolveGameFromChannel("C999")` is called
- **THEN** the helper returns `null`

### Requirement: Data-move via migration 019

The blocking boot migration `019-trivia-games-migration` SHALL, in a single pass, (a) convert legacy dispatcher-style trivia cron jobs into `config.trivia.games[]` entries, then (b) move legacy flat-file trivia data into the per-game directory layout, so newly-created `legacy-<channel>` entries are eligible inheritance targets for the data move. It SHALL NOT modify `data/plugins/trivia/categories.json` or `data/plugins/trivia/users.json`.

#### Scenario: Data-move no-op conditions

- **WHEN** the data-move step runs
- **THEN** it is a no-op if any per-game file already exists under `data/plugins/trivia/games/initialgame/` (idempotent — a prior run is assumed to have migrated)
- **AND** it is a no-op if none of `data/plugins/trivia/{questions,answers,cheats,seasons}.json` exist (no data to migrate)

#### Scenario: Data-move destination priority

- **GIVEN** neither no-op condition holds
- **WHEN** the data-move step selects the destination game name
- **THEN** it picks, in priority order: (a) the first newly-created `legacy-<channel>` entry from the cron-jobs step in this same migration run; (b) the first pre-existing entry in `config.trivia.games[]`; (c) a new fallback entry `{ name: "initialgame", channel: "C000000000", questionCron: "0 0 * * 0", revealCron: "0 0 * * 0", timezone: "UTC", enabled: false }` appended to `config.trivia.games[]`
- **AND** it moves the present flat files into `data/plugins/trivia/games/<target>/<file>.json`, preserving content byte-for-byte

#### Scenario: Fallback initialgame entry stays unscheduled

- **GIVEN** the data move appended the fallback `initialgame` entry
- **WHEN** the plugin loads
- **THEN** its placeholder values parse cleanly, so `parseTriviaGames` does not drop the entry
- **AND** `enabled: false` ensures the plugin's cron reconciler does not spawn schedules for it
- **AND** operators replace the placeholders and flip `enabled` to `true` when ready to resume scheduled trivia for this game

#### Scenario: Fresh deployment writes nothing

- **GIVEN** a deployment with no trivia cron jobs, no `config.trivia.games[]` entries, and no flat data files at `data/plugins/trivia/`
- **WHEN** migration 019 runs at boot
- **THEN** the migration is a no-op — no config entries added, no per-game files created

#### Scenario: Flat data + dispatcher schedule → data lands in legacy-<channel>

- **GIVEN** a deployment with dispatcher-style trivia cron jobs for one channel `C123` AND flat data files at `data/plugins/trivia/`
- **WHEN** migration 019 runs at boot
- **THEN** `config.trivia.games[]` gains a single `legacy-c123` entry (lowercased channel) carrying the schedule's cron/timezone
- **AND** the flat data files are moved into `data/plugins/trivia/games/legacy-c123/`
- **AND** no `initialgame` entry is created
- **AND** the source dispatcher cron jobs are deleted from `cron-jobs.json`

#### Scenario: Flat data + no schedule + no config game → fallback initialgame

- **GIVEN** a deployment with flat data files at `data/plugins/trivia/`, no trivia cron jobs, and no pre-existing `config.trivia.games[]` entries
- **WHEN** migration 019 runs at boot
- **THEN** `config.trivia.games[]` gains a single `initialgame` entry with placeholder `channel`, crons, and `enabled: false`
- **AND** the flat data files are moved into `data/plugins/trivia/games/initialgame/`

#### Scenario: Flat data + pre-existing config game → data lands in first entry

- **GIVEN** a deployment with flat data files AND `config.trivia.games[]` containing entries `[main, secondary]`
- **WHEN** migration 019 runs at boot
- **THEN** `config.trivia.games[]` is unchanged (no new entries added)
- **AND** the flat data files are moved into `data/plugins/trivia/games/main/` (the first pre-existing entry)
- **AND** `data/plugins/trivia/games/secondary/` is untouched

#### Scenario: Multi-channel dispatcher + flat data → data lands in the first newly-created legacy entry

- **GIVEN** a deployment with dispatcher-style cron jobs for two channels `CA` and `CB` AND flat data files
- **WHEN** migration 019 runs at boot
- **THEN** `config.trivia.games[]` gains two `legacy-<channel>` entries
- **AND** the flat data files are moved into the FIRST newly-created entry's directory

#### Scenario: Data-move step is idempotent

- **GIVEN** migration 019 has already run once and `data/plugins/trivia/games/initialgame/` contains migrated files
- **AND** the flat files are no longer present (or are present from a partial earlier run)
- **WHEN** migration 019 runs again at a subsequent boot
- **THEN** the data-move step is a no-op — no files are moved or deleted

#### Scenario: Dispatcher schedule + no flat data → step 1 runs, step 2 is a no-op

- **GIVEN** a deployment with dispatcher-style cron jobs for one channel `C123` AND no flat data files
- **WHEN** migration 019 runs at boot
- **THEN** `config.trivia.games[]` gains the `legacy-c123` entry from step 1
- **AND** no per-game data files are created (nothing to migrate)
- **AND** no `initialgame` fallback is created

#### Scenario: Migration runs before the plugin loads

- **GIVEN** migration 019 is registered with `priority: "blocking"`
- **WHEN** the app boots
- **THEN** migration 019 runs to completion BEFORE the trivia plugin's load function executes
- **AND** the plugin observes the post-migration state of `data/plugins/trivia/` and `config.json`

### Requirement: liveAnswersVisible field on TriviaGame

`TriviaGame` (entries in `config.trivia.games[]`) SHALL accept an optional `liveAnswersVisible: boolean` field, parsed by `parseTriviaGames` and exposed on its returned `TriviaGame` shape for the `liveAnswersVisible` cascade resolved at `post_questions` time (`slot → season → game → workspace → default(true)`). Non-boolean values SHALL be rejected with a logged warning naming the game and the violating value, and treated as absent.

#### Scenario: Absent field cascades to workspace config

- **GIVEN** `config.trivia.games[]` has `{ name: "main", channel: "C123", ... }` (no `liveAnswersVisible` field)
- **AND** `config.trivia.liveAnswersVisible: true`
- **WHEN** `post_questions` resolves the cascade for a question in this game (no season / slot override)
- **THEN** the stamped value is `true` (workspace default carries through)
- **AND** absence is valid: with no workspace value either, the cascade falls through to the `true` default

#### Scenario: Game-level false beats workspace default

- **GIVEN** `config.trivia.games[]` has `{ name: "main", liveAnswersVisible: false, ... }`
- **AND** `config.trivia.liveAnswersVisible: true`
- **AND** no season / slot override
- **WHEN** `post_questions` resolves the cascade for a question in `main`
- **THEN** the stamped value is `false`

#### Scenario: Non-boolean field is rejected

- **GIVEN** `config.trivia.games[]` has `{ name: "main", liveAnswersVisible: "false", ... }` (string, not boolean — strings, numbers, and null are all rejected)
- **WHEN** `parseTriviaGames` runs
- **THEN** a warning is logged identifying the game name and the invalid type
- **AND** the parsed game has no `liveAnswersVisible` field (treated as absent)

#### Scenario: list_games surfaces the field when set

- **GIVEN** a game with `liveAnswersVisible: false`
- **WHEN** `list_games` runs
- **THEN** the per-game entry in its response includes `liveAnswersVisible: false`

#### Scenario: list_games omits the field when absent

- **GIVEN** a game without an explicit `liveAnswersVisible` value
- **WHEN** `list_games` runs
- **THEN** the per-game entry does NOT include a `liveAnswersVisible` field (no default-injection at read time)

### Requirement: revealResponses field on TriviaGame

`TriviaGame` (entries in `config.trivia.games[]`) SHALL accept an optional `revealResponses: "no" | "just-correctness" | "yes"` field, parsed by `parseTriviaGames` and exposed on the parsed `TriviaGame` for the cascade resolved at `post_questions` time (`slot → season → game → workspace → default("yes")`). Other values SHALL be rejected with a logged warning naming the game and the violating value, and treated as absent.

#### Scenario: Absent field cascades to workspace config

- **GIVEN** `config.trivia.games[]` has `{ name: "main", ... }` (no `revealResponses` field)
- **AND** `config.trivia.revealResponses: "just-correctness"`
- **WHEN** `post_questions` resolves the cascade for a question in this game (no season / slot override)
- **THEN** the stamped value is `"just-correctness"` (workspace carries through)
- **AND** absence is valid: with no workspace value either, the cascade falls through to the `"yes"` default

#### Scenario: Game-level value beats workspace default

- **GIVEN** `config.trivia.games[]` has `{ name: "main", revealResponses: "no", ... }`
- **AND** `config.trivia.revealResponses: "yes"`
- **AND** no season / slot override
- **WHEN** `post_questions` resolves the cascade for a question in `main`
- **THEN** the stamped value is `"no"`

#### Scenario: Invalid string value is rejected

- **GIVEN** `config.trivia.games[]` has `{ name: "main", revealResponses: "maybe", ... }`
- **WHEN** `parseTriviaGames` runs
- **THEN** a warning is logged identifying the game name and the invalid value
- **AND** the parsed game has no `revealResponses` field (treated as absent)

#### Scenario: Non-string value is rejected

- **GIVEN** `config.trivia.games[]` has `{ name: "main", revealResponses: true, ... }`
- **WHEN** `parseTriviaGames` runs
- **THEN** a warning is logged
- **AND** the parsed game has no `revealResponses` field

#### Scenario: list_games surfaces revealResponses when set

- **GIVEN** a game with `revealResponses: "no"`
- **WHEN** `list_games` runs
- **THEN** the per-game entry in its response includes `revealResponses: "no"`

#### Scenario: list_games omits revealResponses when absent

- **GIVEN** a game without an explicit `revealResponses` value
- **WHEN** `list_games` runs
- **THEN** the per-game entry does NOT include a `revealResponses` field (no default-injection at read time)

### Requirement: Hint axis at workspace and per-game tiers

The Trivia plugin's runtime configuration SHALL accept an optional `hint` axis at the workspace tier (`config.trivia.hint`) and the per-game tier (`config.trivia.games[i].hint`), resolved at runtime through `slot → season → game → workspace → built-in default` with whole-object replace per tier. The axis shape, parser validation, cascade semantics, and runtime behavior are defined in the `trivia-question-hints` capability.

#### Scenario: No tier sets hint

- **GIVEN** no tier sets `hint`
- **WHEN** the axis is resolved at runtime
- **THEN** the resolved value is `{ mode: "none" }` (no hint generated, no hint UI rendered)

#### Scenario: Workspace hint surfaces via list_games

- **GIVEN** `config.trivia.hint` is `{ mode: "button", minDifficulty: "medium" }`
- **WHEN** `list_games` is called
- **THEN** `workspaceDefaults.hint` matches the stored object exactly (surfaced IF AND ONLY IF `config.trivia.hint` is set, mirroring the additive pattern used for `difficultyRatio`, `format`, `categories`, and `theme`)

#### Scenario: Workspace hint absent when not configured

- **GIVEN** `config.trivia` has no `hint` field set
- **WHEN** `list_games` is called
- **THEN** `workspaceDefaults.hint` is absent from the response

#### Scenario: Per-game hint surfaces via list_games

- **GIVEN** `config.trivia.games[0].name === "main"` and `config.trivia.games[0].hint === { mode: "inline" }`
- **WHEN** `list_games` is called
- **THEN** the entry for `"main"` includes `hint: { mode: "inline" }` exactly as stored
- **AND** an entry whose `config.trivia.games[i].hint` is not set does NOT include `hint`

#### Scenario: Per-game hint overrides workspace tier

- **GIVEN** `config.trivia.hint` is `{ mode: "button" }`
- **AND** `config.trivia.games[0].name === "main"` and `config.trivia.games[0].hint` is `{ mode: "none" }`
- **WHEN** `get_ideas(game: "main")` is invoked with no season-tier hint override
- **THEN** the payload's `suggestedHintMode` is `"none"` (game tier overrode workspace tier — whole-object replace, not field-level merge)

#### Scenario: Per-game hint absent — workspace cascade wins

- **GIVEN** `config.trivia.hint` is `{ mode: "inline", minDifficulty: "hard" }`
- **AND** `config.trivia.games[0].hint` is absent
- **AND** no season is active
- **WHEN** `get_ideas(game: "main")` is invoked and rolls `suggestedDifficulty: "Hard"`
- **THEN** the payload's `suggestedHintMode` is `"inline"`

### Requirement: Per-game and workspace `revealResponses` accept `"just-winners"`

The per-game `revealResponses` field on `TriviaGame` and the workspace-level `config.trivia.revealResponses` field SHALL accept `"just-winners"` in addition to `"no"`, `"just-correctness"`, and `"yes"`. The `upsert_game` and `set_workspace_config` tools SHALL validate and persist the value, and `list_games` SHALL surface it (per-game and in workspace defaults) when set.

#### Scenario: upsert_game persists just-winners

- **WHEN** an admin calls `upsert_game` with `revealResponses: "just-winners"`
- **THEN** the value is validated and written to the game's config
- **AND** `list_games` reports `revealResponses: "just-winners"` for that game

#### Scenario: set_workspace_config persists just-winners default

- **WHEN** an admin calls `set_workspace_config` with `revealResponses: "just-winners"`
- **THEN** the workspace default is persisted as `"just-winners"`

### Requirement: allTimeRow field on TriviaGame and workspace

`TriviaGame` (entries in `config.trivia.games[]`) AND the workspace tier (`config.trivia`) SHALL each accept an optional `allTimeRow: "always" | "never" | "end-of-season-only"` field, resolved at reveal time through `game → workspace → default("end-of-season-only")` with no season or slot tier. It SHALL govern the All-Time leaderboard surface (the normal-reveal `All Time` row and the season-finale All-Time table), per `trivia-seasons`.

#### Scenario: Absent field cascades to workspace then default

- **GIVEN** `config.trivia.games[]` has `{ name: "main", ... }` (no `allTimeRow`)
- **AND** `config.trivia` has no `allTimeRow`
- **WHEN** the reveal flow resolves the cascade for `main`
- **THEN** the resolved value is `"end-of-season-only"` (the built-in default)
- **AND** the value, when set, is exposed on the parsed `TriviaGame` / `TriviaConfig` shapes so the cascade resolver can read it

#### Scenario: Game-level value beats workspace

- **GIVEN** `config.trivia.games[]` has `{ name: "main", allTimeRow: "always", ... }`
- **AND** `config.trivia.allTimeRow: "never"`
- **WHEN** the reveal flow resolves the cascade for `main`
- **THEN** the resolved value is `"always"`

#### Scenario: Invalid value is rejected

- **GIVEN** `config.trivia.games[]` has `{ name: "main", allTimeRow: "sometimes", ... }`
- **WHEN** the config is parsed
- **THEN** a warning is logged identifying the game and the invalid value
- **AND** the parsed game has no `allTimeRow` field (treated as absent)
- **AND** an invalid value at the workspace tier is likewise rejected with a warning naming the tier and the violating value

#### Scenario: upsert_game persists allTimeRow

- **WHEN** `upsert_game({ name: "main", allTimeRow: "always" })` is called
- **THEN** the game entry is persisted with `allTimeRow: "always"`
- **AND** `upsert_game` and `set_workspace_config` accept `allTimeRow` only as one of the three literals, an explicit `null` clears a previously-set value, and omission preserves the existing value

#### Scenario: set_workspace_config persists allTimeRow

- **WHEN** `set_workspace_config({ allTimeRow: "never" })` is called
- **THEN** `config.trivia.allTimeRow` is persisted as `"never"`

#### Scenario: list_games surfaces the field when set

- **GIVEN** a game with `allTimeRow: "always"` and `config.trivia.allTimeRow: "end-of-season-only"`
- **WHEN** `list_games` runs
- **THEN** the per-game entry includes `allTimeRow: "always"`
- **AND** `workspaceDefaults.allTimeRow` is `"end-of-season-only"`

#### Scenario: list_games omits the field when absent

- **GIVEN** a game without an explicit `allTimeRow` and `config.trivia` without `allTimeRow`
- **WHEN** `list_games` runs
- **THEN** the per-game entry does NOT include an `allTimeRow` field (no default injection at read time)
- **AND** `workspaceDefaults.allTimeRow` is absent (it is surfaced IF AND ONLY IF `config.trivia.allTimeRow` is set in the loaded config)

### Requirement: disableAfterRound field on TriviaGame

The `parseTriviaGames` function SHALL accept an optional, game-tier ONLY `disableAfterRound: boolean` field on each entry (no workspace default, no season/slot tier, not a `CascadeAxes` member), surfaced through `upsert_game` and `list_games` following the `tagPlayers`/`tellMeMore` pattern. Its behavioral semantics (wind-down at season close) are specified in the `trivia-game-wind-down` capability.

#### Scenario: Graceful parsing of disableAfterRound

- **WHEN** `parseTriviaGames` parses an entry
- **THEN** an absent `disableAfterRound` reads as `false`
- **AND** a malformed non-boolean value drops the FIELD with a parse issue while preserving the entry, consistent with the sibling optional booleans `tagPlayers`/`scrollToTop`

#### Scenario: upsert_game stores the flag on CREATE

- **WHEN** `upsert_game` creates a game with `disableAfterRound` provided
- **THEN** the value is stored verbatim on the new entry

#### Scenario: upsert_game sets and clears the flag

- **WHEN** `upsert_game` is called with `disableAfterRound: true` for an existing game
- **THEN** the persisted entry carries `disableAfterRound: true`
- **AND** a later `upsert_game` call with `disableAfterRound: null` removes the field
- **AND** a later `upsert_game` call omitting the field preserves the existing value

#### Scenario: list_games surfaces the flag

- **GIVEN** a game with `disableAfterRound: true`
- **WHEN** `list_games` is invoked
- **THEN** the game's entry reports `disableAfterRound: true`
- **AND** games without the field do not report it

### Requirement: tellMeMore field on TriviaGame and workspace

`TriviaGame` (entries in `config.trivia.games[]`) AND the workspace tier (`config.trivia`) SHALL each accept an optional `tellMeMore: { enabled: boolean }` field, resolved at reveal time through `game → workspace → default({ enabled: false })` with no season or slot tier, mirroring the `allTimeRow` pattern. It SHALL govern whether the "Tell me more" button is rendered on the revealed card, per `trivia-tell-me-more`.

#### Scenario: Absent field cascades to workspace then default

- **GIVEN** `config.trivia.games[]` has `{ name: "main", ... }` (no `tellMeMore`)
- **AND** `config.trivia` has no `tellMeMore`
- **WHEN** the reveal flow resolves the cascade for `main`
- **THEN** the resolved value is `{ enabled: false }` (the built-in default)
- **AND** the value, when set, is exposed on the parsed `TriviaGame` / `TriviaConfig` shapes so the resolver can read it

#### Scenario: Game-level value beats workspace

- **GIVEN** `config.trivia.games[]` has `{ name: "main", tellMeMore: { enabled: false }, ... }`
- **AND** `config.trivia.tellMeMore: { enabled: true }`
- **WHEN** the reveal flow resolves the cascade for `main`
- **THEN** the resolved value is `{ enabled: false }`

#### Scenario: Invalid value is rejected

- **GIVEN** `config.trivia.games[]` has `{ name: "main", tellMeMore: "yes", ... }` (not an object with a boolean `enabled`)
- **WHEN** the config is parsed
- **THEN** a warning is logged identifying the game and the invalid value
- **AND** the parsed game has no `tellMeMore` field (treated as absent)
- **AND** an invalid value at the workspace tier is likewise rejected with a warning naming the tier and the violating value

#### Scenario: upsert_game persists tellMeMore

- **WHEN** `upsert_game({ name: "main", tellMeMore: { enabled: true } })` is called
- **THEN** the game entry is persisted with `tellMeMore: { enabled: true }`
- **AND** omitting `tellMeMore` from `upsert_game` or `set_workspace_config` preserves the existing value

#### Scenario: set_workspace_config persists tellMeMore

- **WHEN** `set_workspace_config({ tellMeMore: { enabled: true } })` is called
- **THEN** `config.trivia.tellMeMore` is persisted as `{ enabled: true }`

#### Scenario: Explicit null clears the field

- **WHEN** `upsert_game({ name: "main", tellMeMore: null })` is called on a game that had `tellMeMore` set
- **THEN** the game entry no longer carries a `tellMeMore` field
- **AND** an explicit `null` passed to `set_workspace_config` likewise clears a previously-set workspace value

#### Scenario: list_games surfaces the field when set

- **GIVEN** a game with `tellMeMore: { enabled: true }` and `config.trivia.tellMeMore: { enabled: false }`
- **WHEN** `list_games` runs
- **THEN** the per-game entry includes `tellMeMore: { enabled: true }`
- **AND** `workspaceDefaults.tellMeMore` is `{ enabled: false }`

#### Scenario: list_games omits the field when absent

- **GIVEN** a game without an explicit `tellMeMore` and `config.trivia` without `tellMeMore`
- **WHEN** `list_games` runs
- **THEN** the per-game entry does NOT include a `tellMeMore` field (no default injection at read time)
- **AND** `workspaceDefaults.tellMeMore` is absent (it is surfaced IF AND ONLY IF `config.trivia.tellMeMore` is set in the loaded config)

### Requirement: list_games surfaces every registry axis

The `list_games` tool SHALL project its per-game `axisOverrides` and top-level `workspaceDefaults` from the shared `AXIS_REGISTRY` rather than a hand-maintained field list, so that every cascading axis present in the registry is surfaced. Present-iff-set SHALL hold: an axis field appears for a game only when that game's entry literally set it, and in `workspaceDefaults` only when the workspace tier set it.

#### Scenario: promptMedium surfaces at the game tier

- **WHEN** a game sets `promptMedium` and a `member`+ user calls `list_games`
- **THEN** that game's `axisOverrides` includes `promptMedium` with the configured value

#### Scenario: promptMedium surfaces at the workspace tier

- **WHEN** the workspace tier sets `promptMedium` and a `member`+ user calls `list_games`
- **THEN** the response's `workspaceDefaults` includes `promptMedium`

#### Scenario: New axes surface without editing list_games

- **WHEN** a future cascading axis is added to `CascadeAxes` and `AXIS_REGISTRY`
- **THEN** `list_games` surfaces it in `axisOverrides` and `workspaceDefaults` with no edit to `list_games` itself

### Requirement: Per-slot axis overrides resolve from the effective format

Per-slot cascade-axis overrides SHALL be read from the EFFECTIVE format — `season.format` when the active season defines one, otherwise `game.format` — for ALL cascading axes. The `CascadeContext.slot` tier SHALL be constructed by a single shared helper used by `get_ideas`, `post_questions`, and `explain_cascade`, so all three resolve the slot tier identically.

#### Scenario: Axes share the effective format with categories and post-time axes

- **WHEN** a per-slot cascade-axis override is resolved
- **THEN** it reads the same effective format as per-slot `categories`/`label` and the post-time axes (`liveAnswersVisible`/`revealResponses`)

#### Scenario: Game-format slot axis override takes effect

- **WHEN** no season format is active, a game defines `format.questions[0].answersFormat`, and `get_ideas` resolves slot 0
- **THEN** the slot's `answersFormat` override wins (tier `slot`), instead of being ignored

#### Scenario: Season format still wins when present

- **WHEN** an active season defines a `format` and the game also defines one
- **THEN** the slot tier resolves from the season's format slots, and the game's format slots do not contribute (a season format REPLACES the game format; game-format slots contribute only when no season format is active)

#### Scenario: All three consumers agree on the slot tier

- **WHEN** `get_ideas`, `post_questions`, and `explain_cascade` build a context for the same `(game, slot)`
- **THEN** they produce the same `slot` tier object via the shared `buildCascadeContext` helper

#### Scenario: Out-of-range slot index yields no slot tier

- **WHEN** a slot index is not present in the effective format (or no format is active)
- **THEN** the `slot` tier is `null` and resolution proceeds from season → game → workspace → default (the tools' existing range validation rejects an explicit out-of-range `slot` argument before resolution)

### Requirement: upsert_game surfaces cascade shadowing

`upsert_game` writes the GAME tier; a written field (a cascading axis or the `format` pseudo-field) is "shadowed" when its winning cascade tier is strictly ABOVE `game` — the active `season`, or (for a game with its own `format`) a per-`slot` override masking the game's top-level value. The tool SHALL then include `shadowedBy: { tier: "season" | "slot", slug?: string, fields: string[] }` in its result, and SHALL only DETECT and REPORT shadowing.

#### Scenario: Season-shadowed game edit is reported

- **WHEN** an active season sets `answersFormat` and an admin calls `upsert_game(name, { answersFormat })`
- **THEN** the result includes `shadowedBy: { tier: "season", slug, fields: ["answersFormat"] }`
- **AND** the tool does NOT mutate the season

#### Scenario: Format shadowing is reported as a string pseudo-field

- **WHEN** an active season defines a `format` and an admin calls `upsert_game(name, { answersFormat, format })` with both shadowed
- **THEN** `shadowedBy.fields` is the string array `["answersFormat", "format"]` (not a nested object)
- **AND** `"format"` is resolved via `resolveEffectiveFormat`, not the axis registry

#### Scenario: A game's own format slot shadows its top-level axis

- **WHEN** no season is active, a game has a `format` whose slot overrides `answersFormat`, and an admin calls `upsert_game(name, { answersFormat })`
- **THEN** the result reports `shadowedBy: { tier: "slot", fields: ["answersFormat"] }` (no `slug` — `slug` is present only for `tier: "season"`)

#### Scenario: No active season and no masking slot reports nothing

- **WHEN** the timeline is in a gap (no active season) and no game-format slot overrides the written field
- **THEN** `shadowedBy` is omitted

#### Scenario: Unshadowed edit reports nothing

- **WHEN** an admin edits a game field that no higher tier overrides
- **THEN** the result omits `shadowedBy`

### Requirement: Game-authoritative write default

The admin management instruction SHALL direct that game configuration edits default to the GAME tier (`upsert_game` / `set_workspace_config`), and that a season override (`upsert_season`) is written ONLY when the admin explicitly scopes a change to the current or a specific season. When a game edit is shadowed by an active season, the instruction SHALL direct Claude to surface the shadow and offer to apply the change to the current season too (per the trivia-seasons clear-to-inherit behavior).

#### Scenario: Default edit targets the game

- **WHEN** an admin says "make this game's questions harder" with no season qualifier
- **THEN** Claude edits the game tier (`upsert_game`), not the active season

#### Scenario: Explicit season scope targets the season

- **WHEN** an admin says "for THIS season, switch to image questions"
- **THEN** Claude writes the season override (`upsert_season`)

### Requirement: format axis at per-game tier

The Trivia plugin's runtime configuration SHALL accept an optional per-game `format: SeasonFormat` field on each entry of `config.trivia.games[]`, conforming to the season-tier `format` shape and invariants and validated by `parseTriviaGames` via the `validateFormat` function used by `upsert_season`. A question-cron fire SHALL use the first present tier of `season.format → game.format → (single-question fallback)`.

```
format: {
  questions: Array<{
    label?: string,
    categories?: string[],
    answersFormat?: Record<"boolean" | "choice" | "freeform", number>,
    questionType?: Record<"fact" | "topical", number>,
    freeformAnswerShape?: Record<TriviaFreeformAnswerShape, number>,
    contexts?: Array<{ name: string; weight?: number }>,
    difficulty?: TriviaDifficultyConfig,
    difficultyRatio?: TriviaDifficultyRatioConfig
  }>
}
```

#### Scenario: Game without format inherits the historical single-question behavior

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", ... }` with no `format` and no active season with a `format`
- **WHEN** the question cron fires for game `main`
- **THEN** a single question is posted (pre-format behavior unchanged)

#### Scenario: Game with format posts one question per slot

- **GIVEN** `config.trivia.games[]` contains `{ name: "main", format: { questions: [{ label: "Warmup" }, { label: "Choice", answersFormat: { choice: 1 } }] }, ... }` and no active season with a `format`
- **WHEN** the question cron fires for game `main`
- **THEN** exactly two questions are posted in slot order

#### Scenario: Season format wins over game format

- **GIVEN** game `main` has `format: { questions: [{}] }` (one slot) and the active season has `format: { questions: [{}, {}, {}] }` (three slots)
- **WHEN** the question cron fires for game `main`
- **THEN** three questions are posted (season tier wins per the standard cascade)

#### Scenario: Invalid game format field dropped at load

- **GIVEN** `config.trivia.games[0].format.questions` is `[]` (empty)
- **WHEN** the config is loaded
- **THEN** the entry survives in the parsed result but with no `format` field
- **AND** a logged issue names the field `trivia.games[0].format` and the validator error `format.questions must be a non-empty array`
- **AND** only the invalid field is dropped, matching the lenient axis-bag policy (`parseTriviaAxisBag`) rather than the strict drop-the-whole-entry policy used for scheduling fields like `name` / `channel` / `cron` / `timezone` / `enabled`

#### Scenario: list_games surfaces per-game format when set

- **GIVEN** game `main` has `format: { questions: [{ label: "Warmup" }] }`
- **WHEN** `list_games` is called
- **THEN** the `main` entry includes a `format` field matching the stored value (`list_games` surfaces `format` IF AND ONLY IF the entry has one set)

#### Scenario: list_games omits format when absent

- **GIVEN** game `main` has no `format`
- **WHEN** `list_games` is called
- **THEN** the `main` entry has no `format` key

### Requirement: categories axis at per-game tier

The Trivia plugin's runtime configuration SHALL accept an optional per-game `categories: string[]` field on each entry of `config.trivia.games[]`, which MUST be a non-empty array of strings, deduped (preserving first-occurrence order) by `parseTriviaGames`. A question-cron fire SHALL resolve categories through `slot.categories → phase.categories → season.categories → game.categories → categories.json`.

#### Scenario: Category resolver takes a CascadeContext

- **WHEN** the category pool is resolved
- **THEN** the resolver takes a `CascadeContext` rather than positional tier arguments, so the phase tier is not an additional parameter threaded through every call site
- **AND** `CategorySource` has a `"phase"` member
- **AND** the active phase sits between the slot and its own season (matching the `seasonPhase` placement in the axis cascade), and the game tier sits between the active season and the global `data/plugins/trivia/categories.json` pool

#### Scenario: Game categories override the global pool when no season is active

- **GIVEN** `categories.json` contains `["Science", "History", "Sports"]`
- **AND** `config.trivia.games[0]` is `{ name: "main", categories: ["History"] }`
- **AND** seasons are disabled (or no active season)
- **WHEN** `save_question` is called with `game: "main", category: "Science"`
- **THEN** the tool rejects the call with an error suggesting `add_categories` (the resolved pool for the game is `["History"]`)
- **AND** the `save_question validates category` requirement on the `trivia-categories` capability consults the game tier as part of its active-source-pool resolution

#### Scenario: Season categories win over game categories

- **GIVEN** game `main` has `categories: ["History"]`
- **AND** the active season has `categories: ["Marine Biology"]`
- **WHEN** `save_question` is called with `game: "main", category: "History"`
- **THEN** the tool rejects the call (the active source pool is the season's `["Marine Biology"]`)

#### Scenario: Phase categories win over season categories

- **GIVEN** the active season has `categories: ["Marine Biology"]`
- **AND** its active phase has `categories: ["Deep Sea Horrors"]`
- **WHEN** the active pool is resolved
- **THEN** the pool is `["Deep Sea Horrors"]` and the reported source is `"phase"`

#### Scenario: Slot categories still win over phase categories

- **GIVEN** the active phase has `categories: ["Deep Sea Horrors"]`
- **AND** the resolved slot has `categories: ["Trilobites"]`
- **WHEN** the active pool is resolved
- **THEN** the pool is `["Trilobites"]` and the reported source is `"slot"`

#### Scenario: Invalid game categories field dropped at load

- **GIVEN** `config.trivia.games[0].categories` is `[]` or contains only empty strings
- **WHEN** the config is loaded
- **THEN** the entry survives in the parsed result but with no `categories` field
- **AND** a logged issue names the field `trivia.games[0].categories`

#### Scenario: list_games surfaces per-game categories when set

- **GIVEN** game `main` has `categories: ["History"]`
- **WHEN** `list_games` is called
- **THEN** the `main` entry includes `categories: ["History"]`
- **AND** an entry with no `categories` set has no `categories` key (`list_games` surfaces it IF AND ONLY IF set)

### Requirement: theme axis at per-game tier

The Trivia plugin's runtime configuration SHALL accept an optional per-game `theme: string` field on each entry of `config.trivia.games[]`, which MUST be non-empty after trim and SHALL be trimmed by `parseTriviaGames` before storing. Opener / finale prompt construction SHALL use the first present tier of `phase.theme → season.theme → game.theme → (no theme)`. `list_games` SHALL surface `theme` IF AND ONLY IF set.

#### Scenario: No tier provides a theme

- **GIVEN** no phase, season, or game provides a `theme`
- **WHEN** an opener or finale is rendered
- **THEN** no theme line is rendered

#### Scenario: Game theme used when no season theme is set

- **GIVEN** game `main` has `theme: "Channel Lore Trivia"` and no active season (or active season has no `theme`)
- **WHEN** an opener or finale is rendered for game `main`
- **THEN** the rendered text references `"Channel Lore Trivia"` as the theme

#### Scenario: Season theme wins over game theme

- **GIVEN** game `main` has `theme: "Channel Lore Trivia"` and the active season has `theme: "Halloween Spooktacular"`
- **WHEN** an opener or finale is rendered for game `main`
- **THEN** the rendered text references `"Halloween Spooktacular"`

#### Scenario: Phase theme wins over season theme

- **GIVEN** the active season has `theme: "Halloween Spooktacular"` and its active phase has `theme: "The Gauntlet"`
- **WHEN** an opener or finale is rendered
- **THEN** the rendered text references `"The Gauntlet"`

#### Scenario: Blank game theme field dropped at load

- **GIVEN** `config.trivia.games[0].theme` is `"   "` (whitespace only)
- **WHEN** the config is loaded
- **THEN** the entry survives in the parsed result but with no `theme` field
- **AND** a logged issue names the field `trivia.games[0].theme`
- **AND** a `theme` that is present but not a string is likewise dropped (only the invalid field) with a logged issue, matching the lenient axis-bag policy

#### Scenario: list_games surfaces per-game theme when set

- **GIVEN** game `main` has `theme: "Channel Lore Trivia"`
- **WHEN** `list_games` is called
- **THEN** the `main` entry includes `theme: "Channel Lore Trivia"`

### Requirement: Game config validation is schema-driven

Validation of `TriviaGame` config fields (the axis weight maps, `format`/`slotOverrides` slots, `categories`, `theme`, `instructions`, `additionalInstructions`, per-format `difficulty` ranges) SHALL be one zod schema per concept encoding shape and semantics, with no second hand-rolled validator. The lenient file-load parser (`parseTriviaGames`) and the strict `upsert_game` tool path SHALL validate against the same schema object via `safeParse`.

#### Scenario: Schemas encode semantics as well as shape

- **WHEN** a `TriviaGame` config field is validated
- **THEN** its schema enforces the field's semantics: trim, dedup-preserving-order, weight maps non-negative with at least one strictly positive, and `[min,max]` ranges within 1–10 with min≤max

#### Scenario: A single schema gates both load and tool paths

- **WHEN** the same malformed game field (e.g. an `answersFormat` weight map with all-zero weights) is supplied both via `config.json` at load time and via `upsert_game`
- **THEN** both paths reject it through the same zod schema, the file-load path records a `ParseIssue` and drops the field while keeping the game, and the tool path returns an error result — with no separate hand-rolled validator consulted

#### Scenario: Lenient and strict paths differ only in wrapping

- **WHEN** any invalid field is validated through the file-load path versus the `upsert_game` tool path
- **THEN** both call `safeParse` on the identical schema object, the file-load path accumulates the issue, logs a warning, and drops the field while keeping the rest of the game, and the tool path returns an error result and does NOT apply the change — neither path consults a separate validator, so the two cannot diverge in which inputs they accept

#### Scenario: slotOverrides validated per-slot

- **WHEN** a `slotOverrides` entry is supplied with a slot value that fails the slot schema (e.g. an `answersFormat` with no positive weight)
- **THEN** the schema rejects it with a path-labeled error (e.g. `'slotOverrides.2.answersFormat' must have at least one strictly positive weight`), using the same slot schema applied to `format.questions[n]`

#### Scenario: Adding an axis requires only the schema

- **WHEN** a new validated field is added to a slot or game
- **THEN** the validation rule is added in exactly one schema definition and is honored by every consumer, with no parallel `validate*` function to keep in sync

### Requirement: Game config error-message parity is preserved

The migration to schema-driven validation SHALL preserve the existing labeled error-message contract. Rejection messages SHALL retain their `'field.path' must …` form (path prefix supplied by the shared `zodErrorToResult` formatter, per-rule message from the schema), such that existing tests asserting exact error strings continue to pass unchanged.

#### Scenario: Error strings are byte-identical across every rejection mode

- **WHEN** any invalid game field is validated after the migration — including an `answersFormat` weight map with no positive weight, an unknown key in a weight map, a non-integer weight, a `categories` array that dedupes to empty, an empty-after-trim `theme`, and a difficulty range with `min > max`
- **THEN** each returned error string matches the corresponding pre-migration string captured by the characterization test exactly, and the existing per-validator unit tests asserting those strings continue to pass unchanged

### Requirement: includeRevealInQuestions field on TriviaGame and workspace

`TriviaGame` (entries in `config.trivia.games[]`) AND the workspace tier (`config.trivia`) SHALL each accept an optional `includeRevealInQuestions: "yes" | "no"` field, resolved at reveal time through `game → workspace → default("no")` with no season or slot tier, mirroring the `allTimeRow` pattern. It SHALL govern whether each revealed question's card carries the reveal narrative, per `trivia-reveal-in-cards`.

#### Scenario: Invalid includeRevealInQuestions value is dropped

- **GIVEN** a game or workspace `includeRevealInQuestions` value other than the two literals
- **WHEN** the config is parsed
- **THEN** the parser rejects it with a field-scoped validation error
- **AND** drops the offending value while preserving the rest of the entry

#### Scenario: Absent at both tiers resolves to default

- **GIVEN** a game with no `includeRevealInQuestions` and `config.trivia` with none
- **WHEN** the reveal resolves the axis
- **THEN** it resolves to `"no"`

#### Scenario: Game value wins over workspace

- **GIVEN** a game with `includeRevealInQuestions: "yes"` and `config.trivia.includeRevealInQuestions: "no"`
- **WHEN** the reveal resolves the axis
- **THEN** it resolves to `"yes"`

#### Scenario: upsert_game persists and null clears

- **WHEN** `upsert_game({ name: "main", includeRevealInQuestions: "yes" })` is called, then `upsert_game({ name: "main", includeRevealInQuestions: null })`
- **THEN** after the first call the entry has `includeRevealInQuestions: "yes"`, and after the second the field is absent

#### Scenario: set_workspace_config persists the axis

- **WHEN** `set_workspace_config({ includeRevealInQuestions: "yes" })` is called
- **THEN** `config.trivia.includeRevealInQuestions` is persisted as `"yes"`
- **AND** both `upsert_game` and `set_workspace_config` accept the argument only as one of the two literals, an explicit `null` clears a previously-set value, and omission preserves it

#### Scenario: list_games surfaces per-game and workspace values

- **GIVEN** a game with `includeRevealInQuestions: "yes"` and `config.trivia.includeRevealInQuestions: "no"`
- **WHEN** `list_games` is called
- **THEN** the per-game entry includes `includeRevealInQuestions: "yes"` and `workspaceDefaults.includeRevealInQuestions` is `"no"`

#### Scenario: list_games omits when unset

- **GIVEN** a game without the axis and `config.trivia` without it
- **WHEN** `list_games` is called
- **THEN** the per-game entry omits `includeRevealInQuestions` and `workspaceDefaults.includeRevealInQuestions` is absent

### Requirement: finalRevealSummary field on TriviaGame and workspace

`TriviaGame` (entries in `config.trivia.games[]`) AND the workspace tier (`config.trivia`) SHALL each accept an optional `finalRevealSummary: "yes" | "no" | "in-thread"` field, resolved at reveal time through `game → workspace → default("yes")` with no season or slot tier, mirroring the `allTimeRow` pattern. It SHALL govern the standalone reveal-summary narrative's presence and placement, per `trivia-final-reveal-summary`.

#### Scenario: Invalid finalRevealSummary value is dropped

- **GIVEN** a game or workspace `finalRevealSummary` value other than the three literals
- **WHEN** the config is parsed
- **THEN** the parser rejects it with a field-scoped validation error
- **AND** drops the offending value while preserving the rest of the entry

#### Scenario: Absent at both tiers resolves to default

- **GIVEN** a game with no `finalRevealSummary` and `config.trivia` with none
- **WHEN** the reveal resolves the axis
- **THEN** it resolves to `"yes"`

#### Scenario: Game value wins over workspace

- **GIVEN** a game with `finalRevealSummary: "in-thread"` and `config.trivia.finalRevealSummary: "yes"`
- **WHEN** the reveal resolves the axis
- **THEN** it resolves to `"in-thread"`

#### Scenario: upsert_game persists and null clears

- **WHEN** `upsert_game({ name: "main", finalRevealSummary: "no" })` is called, then `upsert_game({ name: "main", finalRevealSummary: null })`
- **THEN** after the first call the entry has `finalRevealSummary: "no"`, and after the second the field is absent

#### Scenario: set_workspace_config persists the axis

- **WHEN** `set_workspace_config({ finalRevealSummary: "in-thread" })` is called
- **THEN** `config.trivia.finalRevealSummary` is persisted as `"in-thread"`
- **AND** both `upsert_game` and `set_workspace_config` accept the argument only as one of the three literals, an explicit `null` clears a previously-set value, and omission preserves it

#### Scenario: list_games surfaces per-game and workspace values

- **GIVEN** a game with `finalRevealSummary: "in-thread"` and `config.trivia.finalRevealSummary: "yes"`
- **WHEN** `list_games` is called
- **THEN** the per-game entry includes `finalRevealSummary: "in-thread"` and `workspaceDefaults.finalRevealSummary` is `"yes"`

#### Scenario: list_games omits when unset

- **GIVEN** a game without the axis and `config.trivia` without it
- **WHEN** `list_games` is called
- **THEN** the per-game entry omits `finalRevealSummary` and `workspaceDefaults.finalRevealSummary` is absent

### Requirement: upsert_game CREATE requires an initial season when seasons are enabled

When `trivia.seasons.enabled` is `true`, the `upsert_game` CREATE branch (invoked when the named game does not yet exist) SHALL require an `initialSeason` argument and SHALL write it as the new game's first season entry in the same operation that creates the game — so a seasons-enabled game and its current season come into existence atomically, with no window in which the game exists without a current season.

#### Scenario: initialSeason is a minimal timeline bootstrap

- **WHEN** `upsert_game` CREATE validates `initialSeason`
- **THEN** it accepts `slug` (required: non-empty kebab-case string, unique within the new game's timeline), `expectedEndAt` (required: epoch-millis number, strictly greater than the resolved `startedAt`), and `startedAt` (optional: epoch-millis number, defaulting to the creation time `now`)
- **AND** it does NOT accept `categories`, `theme`, `format`, or any cascading axis field — those are tuned after creation in place via `upsert_season`
- **AND** the created season entry carries only `slug`, `startedAt`, and `expectedEndAt`, inheriting everything else from the game/workspace cascade

#### Scenario: CREATE with seasons enabled requires initialSeason

- **GIVEN** `trivia.seasons.enabled` is `true`
- **AND** no game named `"ops"` exists
- **WHEN** `upsert_game({ name: "ops", channel: "C1", questionCron: "0 9 * * 1-5", revealCron: "0 15 * * 1-5", timezone: "America/New_York" })` is called without `initialSeason`
- **THEN** the tool returns a structured error naming `initialSeason` as required
- **AND** no `"ops"` game entry is added to `config.trivia.games[]`

#### Scenario: CREATE with seasons enabled writes the game and first season atomically

- **GIVEN** `trivia.seasons.enabled` is `true`
- **AND** no game named `"ops"` exists
- **WHEN** `upsert_game({ name: "ops", channel: "C1", questionCron: "0 9 * * 1-5", revealCron: "0 15 * * 1-5", timezone: "America/New_York", initialSeason: { slug: "kickoff-2026", expectedEndAt: <T_future> } })` is called
- **THEN** the `"ops"` game is created in `config.trivia.games[]`
- **AND** `data/plugins/trivia/games/ops/seasons.json` contains exactly one entry with `slug: "kickoff-2026"`, `startedAt` equal to the creation time, and `expectedEndAt: <T_future>`
- **AND** that entry has no `categories`, `theme`, `format`, or axis field

#### Scenario: initialSeason startedAt defaults to now

- **GIVEN** `trivia.seasons.enabled` is `true` and no game named `"ops"` exists
- **WHEN** `upsert_game` CREATE is called with `initialSeason: { slug: "kickoff-2026", expectedEndAt: <T_future> }` and no `startedAt`
- **THEN** the seeded season's `startedAt` equals the creation time
- **AND** the season is the current season immediately

#### Scenario: initialSeason rejected when seasons disabled

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `upsert_game` CREATE is called with an `initialSeason` argument
- **THEN** the tool returns a structured error stating seasons are disabled (no timeline exists to seed)
- **AND** no `seasons.json` is written for the game

#### Scenario: initialSeason rejected on UPDATE

- **GIVEN** a game named `"ops"` already exists
- **WHEN** `upsert_game({ name: "ops", initialSeason: { slug: "x", expectedEndAt: <T> } })` is called
- **THEN** the tool returns a structured error directing the caller to `upsert_season`
- **AND** the game's `seasons.json` is unchanged

#### Scenario: initialSeason validates expectedEndAt after startedAt

- **GIVEN** `trivia.seasons.enabled` is `true` and no game named `"ops"` exists
- **WHEN** `upsert_game` CREATE is called with `initialSeason: { slug: "kickoff-2026", startedAt: <T2>, expectedEndAt: <T1> }` where `T1 < T2`
- **THEN** the tool returns a structured validation error
- **AND** no `"ops"` game is created

