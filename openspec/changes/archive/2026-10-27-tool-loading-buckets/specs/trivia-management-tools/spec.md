# Spec Delta

## ADDED Requirements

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

A trivia tool needed by more than one group SHALL be registered once in each of those groups, under each group's full name. `find_previous_questions` SHALL be registered inline (the inline trivia-check instruction calls it), in `trivia:rounds` and in `trivia:play`; `list_games` in `trivia:play` and `trivia:management`; every round tool the admin instructions call interactively in `trivia:rounds` and `trivia:management`.

#### Scenario: Season rollover from the reveal and from an admin

- **WHEN** a season-end reveal fires
- **THEN** it calls `mcp__trivia_rounds__end_season`
- **WHEN** an admin with `trivia:management` attached asks for a mid-season rollover
- **THEN** Claude calls `mcp__trivia_management__end_season`

## MODIFIED Requirements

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
- **AND** the resolved override path of the management instruction is `data/configuration/admin/topics/trivia:management/trivia__trivia-management.md`

### Requirement: Topic-gated tool registration for management tools

The system SHALL register on the `trivia:management` group the seven config-mutation tools (`upsert_game`, `delete_game`, `set_workspace_config`, `upsert_season`, `delete_season`, `add_categories`, `remove_categories`), the correction tools (`override_answer`, `override_question`, `settle_question`, `remove_cheat`), `end_season`, `check_season_status`, `unlock_questions`, `list_seasons`, `get_question_history`, `list_games`, and the round tools its admin instructions call (`get_ideas`, `save_question`, `post_questions`, `compute_answers`, `set_reveal_narrative`, `refresh_question_cards`), so they are absent from the tool catalog when the group is not attached.

#### Scenario: Tools are registered with the topic gate
- **WHEN** the trivia plugin loads
- **THEN** each of those tools is registered through the `trivia:management` handle's `registerTool`, at `admin` except `list_games` at `member`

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
- **THEN** none of the `trivia:management` tools appear (the role gate still applies on top of the group gate)

#### Scenario: Cron-fired runtime sessions never see management tools
- **GIVEN** a scheduled trivia session fired by a cron job
- **WHEN** the tool server assembles the catalog
- **THEN** none of the `trivia:management` tools appear (game specs load `trivia:rounds`, not `trivia:management`)
- **AND** the `trivia:rounds` tools required to post and reveal questions ARE present
