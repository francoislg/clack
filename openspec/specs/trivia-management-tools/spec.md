# trivia-management-tools Specification

## Purpose
Gated admin tools for managing trivia games and seasons, made available only when the `trivia:management` integration is attached.

## Requirements

### Requirement: `trivia:management` integration is plugin-declared

The trivia plugin SHALL declare the `trivia:management` on-demand group at load time via `sdk.registerToolGroup("management", { description })`. The description SHALL name the config tools (`upsert_game`, `delete_game`, `set_workspace_config`, `upsert_season`, `delete_season`, `add_categories`, `remove_categories`), the correction tools and the season tools. The group SHALL NOT appear in `data/config.json` `mcpServers`.

#### Scenario: Plugin declares the integration at load time
- **WHEN** the trivia plugin loads
- **THEN** it calls `sdk.registerToolGroup("management", { description: "..." })`
- **AND** `data/config.json` `mcpServers` does NOT contain a `trivia:management` (or `trivia_management`) entry

#### Scenario: Integration surfaces in the integrations list shown to Claude
- **WHEN** a new admin query session starts
- **AND** the system assembles the integrations catalog for the system prompt
- **THEN** the `trivia:management` entry appears in the catalog with the plugin-declared description
- **AND** Claude can call `attach_integration({ name: "trivia:management" })` and the call validates

#### Scenario: Description enumerates all seven tools
- **WHEN** the trivia plugin's `registerToolGroup("management", …)` call is inspected
- **THEN** the `description` string mentions `upsert_game`, `delete_game`, `set_workspace_config`, `upsert_season`, `delete_season`, `add_categories`, `remove_categories`, `override_answer`, `override_question`, `settle_question`, `remove_cheat`, `end_season`, `check_season_status`, `list_seasons` and `get_question_history` by name

### Requirement: Topic-gated admin instruction

The system SHALL register the trivia admin instructions (the management instruction and the games admin instruction covering seasons, overrides, replays and contests) on the `trivia:management` group, not as baseline. They SHALL load only when the group is active for the session.

#### Scenario: Instruction is registered via `addTopicInstruction`
- **WHEN** the trivia plugin loads
- **THEN** both admin instructions are registered through the `trivia:management` handle's `addInstruction("admin", …)`
- **AND** neither is registered through `sdk.addInlineInstruction`

#### Scenario: Instruction loads only when topic is attached
- **GIVEN** an admin session that has NOT called `attach_integration("trivia:management")`
- **WHEN** the system assembles the admin's system prompt
- **THEN** neither admin instruction is in the assembled prompt

#### Scenario: Instruction loads after attach
- **GIVEN** an admin session that has called `attach_integration("trivia:management")`
- **WHEN** the system assembles the admin's instruction set for the next turn
- **THEN** both admin instructions are present
- **AND** the resolved override path of the management instruction is `data/configuration/admin/topics/trivia+management/trivia__trivia-management.md`

### Requirement: Topic-gated tool registration for management tools

The system SHALL register the trivia admin tools on the `trivia:management` group, so they are absent from the tool catalog when the group is not attached.

#### Scenario: Tools are registered with the topic gate
- **WHEN** the trivia plugin loads
- **THEN** `trivia:management` holds the seven config-mutation tools (`upsert_game`, `delete_game`, `set_workspace_config`, `upsert_season`, `delete_season`, `add_categories`, `remove_categories`), the correction tools (`override_answer`, `override_question`, `settle_question`, `remove_cheat`), `end_season`, `check_season_status`, `unlock_questions`, `list_seasons`, `get_question_history`, `list_games`, `find_previous_questions`, and the round tools its admin instructions call (`get_ideas`, `save_question`, `post_questions`, `compute_answers`, `set_reveal_narrative`, `refresh_question_cards`)
- **AND** each of those tools is registered through the `trivia:management` handle's `registerTool`, at `admin` except `list_games` and `find_previous_questions` at `member`

#### Scenario: Tools hidden from admin without attach
- **GIVEN** an admin session that has NOT called `attach_integration("trivia:management")`
- **WHEN** the tool server assembles the admin's tool catalog for the next turn
- **THEN** none of the `trivia:management` tools appear in the catalog
- **AND** no `trivia:rounds` tool appears either

#### Scenario: Tools visible to admin after attach
- **GIVEN** an admin session that has called `attach_integration("trivia:management")`
- **WHEN** the tool server assembles the admin's tool catalog for the next turn
- **THEN** every `trivia:management` tool appears in the catalog

#### Scenario: Tools hidden from non-admin even after attach
- **GIVEN** a `dev`-role session that has called `attach_integration("trivia:management")`
- **WHEN** the tool server assembles the catalog
- **THEN** none of the admin-tier `trivia:management` tools appear (the role gate still applies on top of the group gate)
- **AND** `list_games` and `find_previous_questions`, registered at `member`, do appear

#### Scenario: Cron-fired runtime sessions never see management tools
- **GIVEN** a scheduled trivia session fired by a cron job
- **WHEN** the tool server assembles the catalog
- **THEN** none of the `trivia:management` tools appear (game specs load `trivia:rounds`, not `trivia:management`)
- **AND** the `trivia:rounds` tools required to post and reveal questions ARE present

### Requirement: Management instruction enumerates all seven tools and includes dispatch heuristic

The body of the `trivia:management` admin instruction SHALL document all seven config-mutation tools (not three) and SHALL include an explicit dispatch heuristic that disambiguates between game-tier and season-tier operations.

#### Scenario: Instruction body lists every gated tool
- **WHEN** the system loads the topic-scoped instruction file
- **THEN** the rendered content mentions `upsert_game`, `delete_game`, `set_workspace_config`, `upsert_season`, `delete_season`, `add_categories`, and `remove_categories` by name

#### Scenario: Instruction body includes dispatch heuristic
- **WHEN** an admin says "update the game config for X" (no season slug named)
- **THEN** the instruction directs Claude to prefer `upsert_game` over `upsert_season`
- **WHEN** an admin says "update the season X" or names a season slug
- **THEN** the instruction directs Claude to prefer `upsert_season` over `upsert_game`

### Requirement: Management instruction covers correcting an already-posted batch

The `TRIVIA_MANAGEMENT_INSTRUCTION` SHALL include guidance for applying a config change to an ALREADY-POSTED batch, stating that config edits via `upsert_game` / `upsert_season` / `set_workspace_config` (including `revealResponses` and `judgeLeniency`) take effect for FUTURE batches only: they do NOT retroactively change a batch that is already posted, and that is the default, intended behavior.

#### Scenario: Instruction documents the reprocess path and prohibitions

- **WHEN** the assembled `TRIVIA_MANAGEMENT_INSTRUCTION` is inspected
- **THEN** it contains a section on correcting an already-posted batch that names the `compute_answers` reprocess → `refresh_question_cards` flow
- **AND** it states that config edits only affect future batches
- **AND** it prohibits re-running the reveal cron via `run_scheduled_message_now` to apply a config change to a posted batch
- **AND** it instructs not to report a change to a posted batch as done unless it was actually reprocessed (no claiming an effect the tools did not produce)

#### Scenario: Instruction details the explicit reprocess path

- **WHEN** the assembled `TRIVIA_MANAGEMENT_INSTRUCTION` is inspected
- **THEN** it gives the path for an explicit admin request: `compute_answers` in reprocess mode targeting that batch (`reprocessBatchId`, or `reprocessQuestionIds`), then `refresh_question_cards` with the returned `batchId`
- **AND** it states that reprocessing re-stamps the current `revealResponses` / `judgeLeniency` and (for freeform) re-judges the retained answers

#### Scenario: Instruction gates reprocessing to explicit admin requests only

- **WHEN** the assembled `TRIVIA_MANAGEMENT_INSTRUCTION` is inspected
- **THEN** it states reprocessing a posted batch is a separate, explicit, admin-initiated action
- **AND** it directs Claude to reprocess ONLY when the admin explicitly asks to update/fix/re-apply something to already-posted questions
- **AND** it forbids reprocessing automatically, as a follow-up to a plain config edit, or on Claude's own initiative
- **AND** after a normal config edit it directs Claude not to reprocess, at most noting the change affects future batches and offering to update the posted batch

### Requirement: Upsert tools accept the four teams fields

`upsert_game`, `upsert_season`, and `set_workspace_config` SHALL accept `teams`, `teamsEnabled`, `teamsFinaleIndividuals`, and `teamsScoring` at their respective tiers with the standard semantics: omit keeps the existing value, explicit `null` clears the field from that tier, and a provided value is validated then replaces. Shadowing detection SHALL cover the teams fields, so a game-tier write masked by a season-tier value returns `shadowedBy`.

#### Scenario: Provided values are validated before replacing

- **WHEN** an admin provides a value for one of the teams fields
- **THEN** a roster is validated per trivia-teams and `teamsScoring` must be a registered mode
- **AND** a valid value replaces the existing one at that tier

#### Scenario: Enabling without a roster is valid staging

- **WHEN** an admin writes `teamsEnabled: true` without a roster at that tier
- **THEN** the write is accepted as valid staging (the roster may live at, or later arrive at, another tier)
- **AND** the empty-effective-roster check is a RUNTIME gate surfaced as a `list_games` warning, never a write-time rejection

#### Scenario: Set roster and enable on the current season

- **WHEN** an admin runs `upsert_season` with `teams: [{ name: "Red", userIds: [...] }, ...]` and `teamsEnabled: true`
- **THEN** the season plays in teams mode and reverts to individual play automatically when it ends

#### Scenario: Null clears one field without touching siblings

- **WHEN** an admin runs `upsert_game` with `teamsEnabled: null` and omits `teams`
- **THEN** the game-tier enablement is removed while the game-tier roster is kept

#### Scenario: Invalid scoring mode rejected

- **WHEN** `teamsScoring: "winner-takes-all"` is passed and no such registry mode exists
- **THEN** the write fails naming the valid modes

#### Scenario: Shadowed game-tier roster surfaced

- **WHEN** an admin writes a game-tier roster while the active season has its own roster
- **THEN** the result includes `shadowedBy: { tier: "season", ... }` listing `teams`

### Requirement: retrieve_scores includes team standings when teams mode is on

`retrieve_scores` SHALL continue to serve the individual leaderboard unchanged in every mode, and SHALL additionally include team standings (computed via the resolved scoring strategy) when the game's effective teams mode is ON.

#### Scenario: Team standings alongside individuals

- **WHEN** `retrieve_scores` runs for a game whose effective `teamsEnabled` is `true` with a non-empty roster
- **THEN** the result carries team standings in addition to the unchanged individual leaderboard

#### Scenario: No team fields when off

- **WHEN** `retrieve_scores` runs with teams mode off
- **THEN** the result is identical to pre-feature behavior

### Requirement: List tools project teams fields present-iff-set

`list_games` SHALL surface the teams fields per game and under `workspaceDefaults`, and `list_seasons` per season, only when set at that tier (no null placeholders). When effective `teamsEnabled` is `true` but the effective roster is empty, `list_games` SHALL include a misconfiguration warning for that game.

#### Scenario: Projection shows only set tiers

- **WHEN** only the workspace defines `teams` and a season defines `teamsEnabled`
- **THEN** `list_games` shows `teams` under `workspaceDefaults` only, and `list_seasons` shows `teamsEnabled` on that season only

#### Scenario: Empty-roster warning

- **WHEN** effective `teamsEnabled` is `true` with an empty effective roster
- **THEN** the game's `list_games` entry carries a warning that teams mode is inert

### Requirement: Admin tools accept and surface answeringType

`upsert_game`, `upsert_season`, and `set_workspace_config` SHALL accept `answeringType: "individual" | "byTeam" | null` with the standard omit-to-keep / null-to-clear semantics and shadowing detection. `list_games` and `list_seasons` SHALL surface the field present-iff-set, and `list_games` SHALL emit a warning when the resolved `answeringType` is `"byTeam"` but inert (teams disabled or empty roster), plus a divergence note when live byTeam questions carry a stamp differing from current config.

#### Scenario: Setting byTeam on a game

- **WHEN** an admin runs `upsert_game` with `answeringType: "byTeam"` on a game whose teams config is enabled with a roster
- **THEN** the field persists at the game tier and subsequent `post_questions` fires stamp `"byTeam"`

#### Scenario: Inert warning surfaces

- **WHEN** `list_games` runs for a game resolving `answeringType: "byTeam"` with an empty effective roster
- **THEN** the entry carries a warning naming the inert `answeringType` and the missing precondition

#### Scenario: Clearing answeringType with null

- **WHEN** an admin runs `upsert_game` with `answeringType: null` on a game where it was previously `"byTeam"`
- **THEN** the game-tier field is removed, subsequent `post_questions` fires resolve `answeringType` from the remaining tiers (or the `"individual"` default), and `list_games` no longer surfaces the field for that game

#### Scenario: Shadowing detection on a masked write

- **WHEN** an admin sets `answeringType` at the game tier while the active season already sets `answeringType`
- **THEN** `upsert_game` persists the game value and returns a `shadowedBy` note stating the season tier masks it, per the existing shadowing-detection mechanism

### Requirement: `trivia:rounds` cron-only group

The trivia plugin SHALL register a cron-only group `trivia:rounds` holding the tools its game crons call: `get_ideas`, `save_question`, `find_previous_questions`, `find_previous_subjects`, `post_questions`, `lock_questions`, `compute_answers`, `set_reveal_narrative`, `refresh_question_cards`, `settle_question`, `remind_unplayed` and `end_season`. Every trivia game spec SHALL load it through `toolGroups`.

#### Scenario: A game cron fire

- **WHEN** a trivia question, lock, reveal, prep or reminder cron fires
- **THEN** the `trivia:rounds` tools are in the turn's tool list

#### Scenario: An interactive owner turn

- **WHEN** the owner sends "hello" in a DM
- **THEN** no `trivia:rounds` tool is in the turn's tool list
- **AND** `trivia:rounds` is not in the integrations catalog

### Requirement: `trivia:play` on-demand group

The trivia plugin SHALL register an on-demand group `trivia:play` for player questions about games, scores and past questions, holding `list_games`, `retrieve_scores`, `find_previous_questions` and `explain_cascade` at their existing roles.

#### Scenario: A player asks for the standings

- **WHEN** a member asks Clack for the trivia leaderboard
- **THEN** the catalog lists `trivia:play`
- **AND** attaching it makes `retrieve_scores` available along with the `trivia` plugin topic

### Requirement: Shared trivia tools are registered per group

A trivia tool needed by more than one group SHALL be registered once in each of those groups, under each group's full name. `find_previous_questions` SHALL be registered inline (the inline trivia-check instruction calls it), and in `trivia:rounds`, `trivia:play` and `trivia:management`; `list_games` in `trivia:play` and `trivia:management`; every round tool the admin instructions call interactively in `trivia:rounds` and `trivia:management`.

#### Scenario: Season rollover from the reveal and from an admin

- **WHEN** a season-end reveal fires
- **THEN** it calls `mcp__trivia_rounds__end_season`
- **WHEN** an admin with `trivia:management` attached asks for a mid-season rollover
- **THEN** Claude calls `mcp__trivia_management__end_season`

#### Scenario: Admin replace flow checks the replacement for duplicates

- **WHEN** an admin with `trivia:management` attached replaces a question
- **THEN** Claude can call `mcp__trivia_management__find_previous_questions` with `similarTo` on the replacement draft before `save_question`
