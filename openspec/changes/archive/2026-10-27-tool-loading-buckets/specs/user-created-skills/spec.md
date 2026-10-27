# Spec Delta

## MODIFIED Requirements

### Requirement: userSkills Config Block

The system SHALL accept an optional `userSkills` block in `data/config.json` with an `enabled: boolean` field and an optional `maxBodyChars` integer field (1,000 to 200,000, default 30,000). When `enabled` is `false` or the block is absent, the feature SHALL be fully inert. The parser SHALL reject non-object `userSkills`, non-boolean `enabled`, a `maxBodyChars` that is not an integer in range, and unknown sibling keys with clear errors.

#### Scenario: Disabled feature is fully inert
- **GIVEN** `userSkills.enabled` is `false` or the block is absent
- **WHEN** sessions, prompts, and the Home Tab are built
- **THEN** none of the new MCP tools are registered
- **AND** the prompt catalog renders no "USER SKILLS" subsection
- **AND** the Home Tab Skills section is hidden
- **AND** the `data/user-skills/` directory is ignored even if it contains files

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
- **AND** subsequent new sessions register the user-skills MCP tools on the core group `clack:skills-authoring`
- **AND** subsequent prompt builds include the "USER SKILLS" subsection (when at least one enabled skill exists)

#### Scenario: Tools absent until the group loads

- **GIVEN** `userSkills.enabled === true`
- **WHEN** a turn has not loaded `clack:skills-authoring` (attached through `attach_integration("clack:skills-authoring")`, pre-attached, or resumed)
- **THEN** `list_user_skills`, `propose_skill_create`, `propose_skill_update`, `propose_skill_disable` and `propose_skill_restore` are not in the turn's tool list
- **AND** after `attach_integration("clack:skills-authoring")` the ones the caller's role allows are

### Requirement: propose_skill_create Tool

The `propose_skill_create({ name, description, body })` MCP tool SHALL be registered on `clack:skills-authoring` when `userSkills.enabled === true` and SHALL be available, once that group is loaded, to any user permitted by `canCreateUserSkill(role)` (member or higher). The tool SHALL stage a `skill_create` intent containing `{ slug, description, body, ownerUserId }` and return a ref ID for `submit_response`.

#### Scenario: Successful staging

- **GIVEN** the caller is a member and the slug `copy-improver` does not yet exist
- **WHEN** Claude calls `propose_skill_create({ name: "copy-improver", description: "...", body: "..." })`
- **THEN** the tool returns text including a ref ID and a summary of the staged skill
- **AND** the intent store contains an entry of type `skill_create` keyed by that ref

#### Scenario: Slug collision rejected

- **GIVEN** `data/user-skills/copy-improver/` already exists (enabled or disabled)
- **WHEN** Claude calls `propose_skill_create({ name: "copy-improver", ... })`
- **THEN** the tool returns an error identifying the slug as already taken
- **AND** the tool guidance suggests updating the existing skill or choosing a different slug

#### Scenario: Tool unavailable when feature disabled

- **GIVEN** `userSkills.enabled === false`
- **WHEN** Claude attempts to call `propose_skill_create`
- **THEN** the tool is not registered for the session and the call fails at the SDK layer (or is rejected by the server with "tool not available")

### Requirement: propose_skill_update Tool

The `propose_skill_update({ name, description?, body?, editable_by_anyone? })` MCP tool SHALL be registered on `clack:skills-authoring` when `userSkills.enabled === true` and SHALL stage a `skill_update` intent. Editing `description`/`body` SHALL require `canEditUserSkillContent(role, ownerUserId, callerUserId, editableByAnyone)`. Setting `editable_by_anyone` SHALL additionally require `canManageUserSkill(role, ownerUserId, callerUserId)`.

#### Scenario: Owner can stage content update

- **GIVEN** `copy-improver` is owned by Slack user U123 and the caller is U123
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", body: "..." })`
- **THEN** the tool stages a `skill_update` intent and returns a ref ID

#### Scenario: Admin can stage update on someone else's skill

- **GIVEN** `copy-improver` is owned by U123 and the caller is an admin U456
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", description: "..." })`
- **THEN** the tool stages the intent and returns a ref ID

#### Scenario: Non-owner member can stage content update on everyone-editable skill

- **GIVEN** `copy-improver` is owned by U123 with `editableByAnyone: true` and the caller is member U789
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", body: "..." })`
- **THEN** the tool stages the intent and returns a ref ID

#### Scenario: Non-owner member rejected on a default skill

- **GIVEN** `copy-improver` is owned by U123 with `editableByAnyone` absent and the caller is U789 (member, non-owner)
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", body: "..." })`
- **THEN** the tool returns an error identifying the caller as lacking edit permission for that skill

#### Scenario: Non-manager rejected when setting editable_by_anyone

- **GIVEN** `copy-improver` is owned by U123 with `editableByAnyone: true` and the caller is member U789
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", editable_by_anyone: false })`
- **THEN** the tool rejects the call, returning an error identifying that changing the editable-by-everyone setting requires owner or admin

#### Scenario: Owner can set editable_by_anyone

- **GIVEN** `copy-improver` is owned by U123 and the caller is U123
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", editable_by_anyone: true })`
- **THEN** the tool stages a `skill_update` intent carrying `editableByAnyone: true` and returns a ref ID

#### Scenario: Update to unknown slug rejected

- **WHEN** Claude calls `propose_skill_update({ name: "ghost", body: "..." })`
- **THEN** the tool returns an error identifying the skill as not found

#### Scenario: Update to disabled skill rejected

- **GIVEN** `copy-improver` has `disabledAt` set in its `.meta.json`
- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver", body: "..." })`
- **THEN** the tool returns an error directing the caller to restore the skill first with `propose_skill_restore`

#### Scenario: Missing all fields rejected

- **WHEN** Claude calls `propose_skill_update({ name: "copy-improver" })`
- **THEN** the tool returns a validation error identifying at least one of `description`, `body`, or `editable_by_anyone` as required (at least one MUST be provided)

### Requirement: propose_skill_disable Tool

The `propose_skill_disable({ name, delete? })` MCP tool SHALL be registered on `clack:skills-authoring` when `userSkills.enabled === true`.

When `delete` is absent or `false`, the tool SHALL stage a `skill_disable` intent. Permission gate is `canManageUserSkill(role, ownerUserId, callerUserId)` — owner OR admin+ — and SHALL NOT be widened by `editableByAnyone`. Already-disabled skills SHALL be rejected.

#### Scenario: Owner can stage disable

- **GIVEN** `copy-improver` is owned by U123, enabled, and the caller is U123
- **WHEN** Claude calls `propose_skill_disable({ name: "copy-improver" })`
- **THEN** the tool stages the `skill_disable` intent and returns a ref ID

#### Scenario: Disable on already-disabled skill rejected

- **GIVEN** `copy-improver` has `disabledAt` already set
- **WHEN** Claude calls `propose_skill_disable({ name: "copy-improver" })`
- **THEN** the tool returns an error identifying the skill as already disabled

#### Scenario: Non-owner non-admin rejected even when editableByAnyone

- **GIVEN** `copy-improver` has `editableByAnyone: true` and caller U789 is not the owner and not admin+
- **WHEN** Claude calls `propose_skill_disable({ name: "copy-improver" })`
- **THEN** the tool returns an error identifying the caller as lacking permission

### Requirement: propose_skill_restore Tool

The `propose_skill_restore({ name })` MCP tool SHALL be registered on `clack:skills-authoring` when `userSkills.enabled === true` and SHALL stage a `skill_restore` intent that clears `disabledAt`. Permission gate is `canManageUserSkill(role, ownerUserId, callerUserId)` — owner OR admin+ — and SHALL NOT be widened by `editableByAnyone`. Restore SHALL reject skills that are not currently disabled.

#### Scenario: Owner can stage restore on their disabled skill

- **GIVEN** `copy-improver` is owned by U123 and `disabledAt` is set
- **WHEN** the caller U123 calls `propose_skill_restore({ name: "copy-improver" })`
- **THEN** the tool stages the intent and returns a ref ID

#### Scenario: Restore on enabled skill rejected

- **GIVEN** `copy-improver` has no `disabledAt`
- **WHEN** Claude calls `propose_skill_restore({ name: "copy-improver" })`
- **THEN** the tool returns an error identifying the skill as not disabled

#### Scenario: Non-manager rejected even when editableByAnyone

- **GIVEN** `copy-improver` has `editableByAnyone: true`, `disabledAt` set, and caller U789 is a non-owner member
- **WHEN** Claude calls `propose_skill_restore({ name: "copy-improver" })`
- **THEN** the tool returns an error identifying the caller as lacking permission

### Requirement: list_user_skills Tool

The `list_user_skills({ owner? })` MCP tool SHALL be registered on `clack:skills-authoring` when `userSkills.enabled === true` and SHALL return all enabled user skills (or all when no filter), each line showing the slug, description, owner Slack user ID, and "(disabled)" badge if applicable. An optional `owner` arg filters by `ownerUserId`. The tool SHALL be available to anyone once that group is loaded (no role gate).

#### Scenario: List all enabled skills

- **GIVEN** three enabled user skills and one disabled
- **WHEN** Claude calls `list_user_skills({})`
- **THEN** the tool returns text listing all four skills, with the disabled one marked

#### Scenario: Filter by owner

- **GIVEN** `copy-improver` owned by U123 and `meeting-notes` owned by U456
- **WHEN** Claude calls `list_user_skills({ owner: "U123" })`
- **THEN** the tool returns only `copy-improver`

#### Scenario: Empty pack

- **GIVEN** no user skills exist
- **WHEN** Claude calls `list_user_skills({})`
- **THEN** the tool returns a clear "no user skills found" message
