## MODIFIED Requirements

### Requirement: userSkills Config Block

The system SHALL accept an optional `userSkills` block in `data/config.json` with an `enabled: boolean` field and an optional `maxBodyChars` integer field (1,000 to 200,000, default 30,000). When `enabled` is `false` or the block is absent, the feature SHALL be fully inert: none of the new MCP tools are registered, the prompt catalog renders no "USER SKILLS" subsection, the Home Tab Skills section is hidden, and the `data/user-skills/` directory is ignored even if it contains files. The parser SHALL reject non-object `userSkills`, non-boolean `enabled`, a `maxBodyChars` that is not an integer in range, and unknown sibling keys with clear errors.

#### Scenario: Default disabled when block absent

- **GIVEN** `data/config.json` contains no `userSkills` field
- **WHEN** `loadConfig()` runs
- **THEN** the returned Config has `userSkills.enabled === false` (or `userSkills` is `undefined` and consumers treat that as disabled)
- **AND** no user-skills MCP tools are registered for new sessions

#### Scenario: Explicit enable

- **GIVEN** `data/config.json` contains `"userSkills": { "enabled": true }`
- **WHEN** `loadConfig()` runs
- **THEN** `getConfig().userSkills.enabled` is `true`
- **AND** the effective body cap is 30,000 characters

#### Scenario: Body cap overridden

- **GIVEN** `data/config.json` contains `"userSkills": { "enabled": true, "maxBodyChars": 50000 }`
- **WHEN** `loadConfig()` runs
- **THEN** the effective body cap is 50,000 characters

#### Scenario: Out-of-range body cap rejected

- **GIVEN** `data/config.json` sets `userSkills.maxBodyChars` to `500`, `200001` or `30000.5`
- **WHEN** `loadConfig()` runs
- **THEN** a clear error identifying `userSkills.maxBodyChars` is thrown

#### Scenario: Invalid type rejected

- **GIVEN** `data/config.json` contains `"userSkills": { "enabled": "yes" }`
- **WHEN** `loadConfig()` runs
- **THEN** a clear error identifying `userSkills.enabled` as requiring boolean is thrown

#### Scenario: Toggling enabled hot-reloads via lifecycle

- **GIVEN** Clack is running with `userSkills.enabled: false`
- **WHEN** an admin edits `data/config.json` to set `userSkills.enabled: true`
- **THEN** the existing config watcher triggers a full lifecycle reload
- **AND** subsequent new sessions register the user-skills MCP tools
- **AND** subsequent prompt builds include the "USER SKILLS" subsection (when at least one enabled skill exists)

## ADDED Requirements

### Requirement: Skill body size cap

Every path that creates a user skill or replaces its body SHALL refuse a body longer than the effective cap (`userSkills.maxBodyChars`, default 30,000 characters, measured on the trimmed body). The refusal SHALL state the body's length and the cap. The paths are `propose_skill_create`, `propose_skill_update` when `body` is given, the Home Tab create and edit modals (shown as an error on the body field), and the storage operations `writeUserSkill` / `updateUserSkill`, which throw. An update that does not replace the body, a disable and a restore SHALL succeed on a skill whose stored body is already over the cap, and such a skill SHALL still load through `load_skill`. At boot and on soft restart, when at least one enabled skill's body is over the cap, the owner SHALL receive one DM naming each such skill with its length and the cap. The Home Tab field errors and the owner DM go straight to Slack and SHALL go through `t()` (EN and FR); the tool errors are returned to Claude and stay English.

#### Scenario: Oversized create refused at the tool

- **GIVEN** the effective cap is 30,000
- **WHEN** Claude calls `propose_skill_create` with a 30,001-character body
- **THEN** the tool returns an error stating the body is 30,001 characters and the cap is 30,000
- **AND** no intent is staged

#### Scenario: Body at the cap accepted

- **WHEN** Claude calls `propose_skill_create` with a 30,000-character body
- **THEN** the tool stages the intent

#### Scenario: Oversized body update refused

- **GIVEN** an existing skill and the effective cap is 30,000
- **WHEN** Claude calls `propose_skill_update` with a 40,000-character `body`
- **THEN** the tool returns an error stating the body's length and the cap

#### Scenario: Description edit on an oversized skill

- **GIVEN** a skill whose stored body is 99,000 characters
- **WHEN** its owner stages and applies `propose_skill_update` with only `description`
- **THEN** the update succeeds and the body is unchanged

#### Scenario: Cap lowered after staging

- **GIVEN** a `skill_create` intent staged with a 25,000-character body
- **AND** an admin then sets `maxBodyChars` to 20,000
- **WHEN** a user clicks the intent's button
- **THEN** `writeUserSkill` refuses it and the user sees the length and cap

#### Scenario: Cap lowered after staging an update

- **GIVEN** a `skill_update` intent staged with a 25,000-character body
- **AND** an admin then sets `maxBodyChars` to 20,000
- **WHEN** a user clicks the intent's button
- **THEN** `updateUserSkill` refuses it and the user sees the length and cap

#### Scenario: Oversized body in the Home Tab create modal

- **WHEN** a user submits the Home Tab create modal with a body over the cap
- **THEN** the modal stays open with an error on the body field stating the length and the cap

#### Scenario: Oversized body in the Home Tab edit modal

- **WHEN** a user submits the Home Tab edit modal with a body over the cap
- **THEN** the modal stays open with an error on the body field stating the length and the cap

#### Scenario: Owner told about oversized skills at boot

- **GIVEN** two enabled skills have bodies over the cap
- **WHEN** Clack boots, or soft-restarts
- **THEN** the owner receives one DM listing both skills with their lengths and the cap

#### Scenario: No notice when nothing is over the cap

- **GIVEN** no enabled skill's body is over the cap
- **WHEN** Clack boots
- **THEN** the owner receives no DM about skill sizes
