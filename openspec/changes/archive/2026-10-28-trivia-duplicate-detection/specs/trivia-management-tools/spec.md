## MODIFIED Requirements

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
