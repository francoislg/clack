# user-created-skills Specification

## Purpose
Enable org members to author reusable skills directly from Slack, persisted on disk and available in every Claude session. Skills are discoverable via the Home Tab, loadable on-demand via `load_skill`, and manageable (create, update, disable, restore) through intent-staged Slack actions.

## Requirements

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

### Requirement: User Skill Storage Layout

When `userSkills.enabled === true`, the system SHALL recognize user-authored skills under `data/user-skills/<slug>/` where each `<slug>` directory contains a `SKILL.md` and a `.meta.json` sidecar. The `name` field in the SKILL.md frontmatter MUST equal the directory slug. Directories missing `SKILL.md` or `.meta.json` SHALL be ignored (logged at debug level). The optional `editableByAnyone` field SHALL default to `false` when absent.

#### Scenario: Skill directory file formats
- **WHEN** a `<slug>` directory is read
- **THEN** `SKILL.md` holds YAML frontmatter (`name`, `description`) followed by the body
- **AND** `.meta.json` is a JSON sidecar with `{ ownerUserId, createdAt, updatedAt, disabledAt?, editableByAnyone? }`

#### Scenario: Missing or empty skills directory is valid
- **GIVEN** `userSkills.enabled === true` and `data/user-skills/` does not exist or holds no skills
- **WHEN** discovery scans
- **THEN** the feature stays enabled and the result is an empty pack

#### Scenario: Discovery finds well-formed skills

- **GIVEN** `data/user-skills/copy-improver/SKILL.md` exists with frontmatter `name: copy-improver` and a non-empty description
- **AND** `data/user-skills/copy-improver/.meta.json` exists with valid JSON
- **WHEN** the user-skills discovery scans the directory
- **THEN** `copy-improver` is returned in the result list with its metadata

#### Scenario: Directory missing SKILL.md is ignored

- **GIVEN** `data/user-skills/broken/.meta.json` exists but `data/user-skills/broken/SKILL.md` does not
- **WHEN** discovery scans
- **THEN** `broken` is NOT included in the result list
- **AND** a debug-level log records the skip reason

#### Scenario: Directory missing .meta.json is ignored

- **GIVEN** `data/user-skills/orphan/SKILL.md` exists but `data/user-skills/orphan/.meta.json` does not
- **WHEN** discovery scans
- **THEN** `orphan` is NOT included in the result list

#### Scenario: Frontmatter name mismatch is ignored

- **GIVEN** `data/user-skills/foo/SKILL.md` has frontmatter `name: bar`
- **WHEN** discovery scans
- **THEN** the skill is NOT included in the result list
- **AND** a debug-level log records the name mismatch

#### Scenario: Meta without editableByAnyone is valid

- **GIVEN** `data/user-skills/legacy/.meta.json` has `{ ownerUserId, createdAt, updatedAt }` and no `editableByAnyone`
- **WHEN** discovery scans
- **THEN** `legacy` is included with `editableByAnyone` resolved to `false`

### Requirement: Slug Validation

The system SHALL validate slugs against the Claude Code skill spec: `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`, length 1 to 64. Validation SHALL run both at the MCP tool layer (rejecting bad input before staging) and at the handler layer (defense in depth). The description (frontmatter `description` / "trigger") SHALL be 1 to 1024 characters after trimming.

#### Scenario: Valid slug accepted

- **WHEN** Claude calls `propose_skill_create({ name: "copy-improver", ... })`
- **THEN** the tool stages the intent

#### Scenario: Uppercase rejected

- **WHEN** Claude calls `propose_skill_create({ name: "CopyImprover", ... })`
- **THEN** the tool returns a validation error identifying the slug as requiring lowercase

#### Scenario: Leading hyphen rejected

- **WHEN** Claude calls `propose_skill_create({ name: "-bad", ... })`
- **THEN** the tool returns a validation error identifying the slug as not allowed to start with a hyphen

#### Scenario: Double hyphen rejected

- **WHEN** Claude calls `propose_skill_create({ name: "double--hyphen", ... })`
- **THEN** the tool returns a validation error identifying the slug as not allowed to contain consecutive hyphens

#### Scenario: Trailing hyphen rejected

- **WHEN** Claude calls `propose_skill_create({ name: "trailing-", ... })`
- **THEN** the tool returns a validation error identifying the slug as not allowed to end with a hyphen

#### Scenario: Over-length slug rejected

- **WHEN** Claude calls `propose_skill_create({ name: "a".repeat(65), ... })`
- **THEN** the tool returns a validation error identifying the 64-char limit

#### Scenario: Empty description rejected

- **WHEN** Claude calls `propose_skill_create({ name: "x", description: "  ", body: "..." })`
- **THEN** the tool returns a validation error identifying the description as required and non-empty after trimming

#### Scenario: Over-length description rejected

- **WHEN** Claude calls `propose_skill_create({ name: "x", description: "a".repeat(1025), body: "..." })`
- **THEN** the tool returns a validation error identifying the 1024-char limit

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

### Requirement: propose_skill_disable Delete Mode

When `delete` is `true`, `propose_skill_disable` SHALL stage a `skill_delete` intent containing `{ slug }` for permanent, irreversible removal of the skill directory. The permission gate in this mode SHALL be `canDeleteUserSkill(role)` — **admin or owner only** — and SHALL NOT be widened by `editableByAnyone` or by skill ownership (a non-admin owner CANNOT delete).

#### Scenario: Tool guidance contrasts delete with disable

- **WHEN** Claude reads the `propose_skill_disable` tool guidance
- **THEN** it documents the `delete` flag
- **AND** emphasizes that `delete: true` is permanent and irreversible whereas the default soft-disable is reversible via `propose_skill_restore`

#### Scenario: Admin can stage delete via the flag

- **GIVEN** `copy-improver` exists and the caller has role `admin`
- **WHEN** Claude calls `propose_skill_disable({ name: "copy-improver", delete: true })`
- **THEN** the tool stages a `skill_delete` intent and returns a ref ID

#### Scenario: Non-admin owner rejected on delete

- **GIVEN** `copy-improver` is owned by U123 (a `member`) and the caller is U123
- **WHEN** Claude calls `propose_skill_disable({ name: "copy-improver", delete: true })`
- **THEN** the tool returns an error identifying that deletion requires admin or owner

#### Scenario: Delete of an already-disabled skill allowed

- **GIVEN** `copy-improver` has `disabledAt` set and the caller has role `admin`
- **WHEN** Claude calls `propose_skill_disable({ name: "copy-improver", delete: true })`
- **THEN** the tool stages a `skill_delete` intent (it does NOT reject as already-disabled; a disabled skill may be deleted directly)

#### Scenario: Delete of unknown skill rejected

- **WHEN** Claude calls `propose_skill_disable({ name: "ghost", delete: true })` and no such skill exists
- **THEN** the tool returns an error identifying the skill as not found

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

### Requirement: editableByAnyone Attribute

A user skill SHALL support an optional `editableByAnyone: boolean` attribute, persisted in its `.meta.json` sidecar alongside `ownerUserId`/`disabledAt`. When `true`, the skill's CONTENT (frontmatter description and body) MAY be edited by any user permitted by `canCreateUserSkill` (member or higher), in addition to the owner and admins+. The attribute SHALL be preserved unless explicitly changed by a manager.

#### Scenario: Attribute does not widen management rights

- **GIVEN** `copy-improver` has `editableByAnyone: true` and the caller is a non-owner member
- **WHEN** the caller tries to disable or restore the skill, or change the attribute itself
- **THEN** the attribute grants no such permission

#### Scenario: Absent attribute reads as false

- **GIVEN** `data/user-skills/copy-improver/.meta.json` exists without an `editableByAnyone` field
- **WHEN** the skill is read from disk
- **THEN** its `editableByAnyone` resolves to `false`
- **AND** no migration of pre-existing skills is required

#### Scenario: Attribute round-trips through meta

- **GIVEN** a skill written with `editableByAnyone: true`
- **WHEN** the skill is re-read from disk
- **THEN** its `editableByAnyone` is `true`

#### Scenario: Attribute preserved across content update

- **GIVEN** `copy-improver` has `editableByAnyone: true`
- **WHEN** a content-only update (new body, no `editableByAnyone` provided) is applied
- **THEN** the persisted `.meta.json` still has `editableByAnyone: true`

#### Scenario: Attribute preserved across disable and restore

- **GIVEN** `copy-improver` has `editableByAnyone: true`
- **WHEN** the skill is disabled and later restored
- **THEN** `editableByAnyone` remains `true` in `.meta.json` throughout

### Requirement: Shared Skills Presentation

Shared status SHALL be conveyed by the Home Tab grouping alone — skill rows carry NO badge for `editableByAnyone`, and rows in the Shared group omit the owner mention. The skill EDIT modal SHALL name the original creator ("Created by <@owner>") and keep the "Shared" checkbox (owner/admin-gated) as the flag's control surface.

#### Scenario: No badge or owner on shared rows

- **GIVEN** a skill with `editableByAnyone: true`
- **WHEN** the Home Tab Skills section renders
- **THEN** the row appears under the "Shared" header with no shared badge and no owner mention

#### Scenario: Edit modal names the creator

- **WHEN** the edit modal opens for any skill
- **THEN** it shows "Created by" with the owner's mention

### Requirement: Grouped Home Tab Skills Sections

The Home Tab Skills section SHALL partition skills into up to three viewer-relative subsections rendered in order and omitted when empty: **Shared** (`editableByAnyone` skills, labeled "Shared"), **Yours** (viewer-owned non-shared skills), and other users' non-shared skills (labeled "Non-Accessible" for non-admins, "Other users'" for admins). Rows SHALL keep their existing content and permission-gated Edit affordances.

#### Scenario: Group headers are localized

- **WHEN** the grouped subsections render
- **THEN** all headers are `t()`-sourced with en + fr parity

#### Scenario: Non-admin sees three groups

- **WHEN** a non-admin opens the Skills section and there exist a shared skill, one of their own, and another user's non-shared skill
- **THEN** the section shows "Shared", "Yours", and "Non-Accessible" headers in that order
- **AND** only the first two groups' rows carry an Edit button for this viewer (non-admins get no Edit button in the third subsection)

#### Scenario: Empty groups are omitted

- **WHEN** the viewer owns no skills
- **THEN** the "Yours" header does not render

#### Scenario: Admin third group keeps controls

- **WHEN** an admin views another user's non-shared skill
- **THEN** it renders under the "Other users'" header with the Edit affordance

### Requirement: Permission-Aware Edit Modal

The Home Tab edit modal SHALL be scoped to the viewer's capability; the modal builder SHALL accept whether the viewer can MANAGE the skill (`canManageUserSkill`). When the viewer can manage, the modal SHALL render the editable-by-everyone checkbox and the Disable/Restore lifecycle button. When the viewer can edit content but NOT manage, the modal SHALL render only the description and body inputs — no checkbox and no lifecycle button.

#### Scenario: Edit button follows content permission

- **WHEN** the Home Tab renders a skill row
- **THEN** the edit button is shown whenever the viewer can edit content (`canEditUserSkillContent`)

#### Scenario: Owner sees full modal

- **GIVEN** `copy-improver` is owned by U123 and U123 opens the edit modal
- **WHEN** the modal renders
- **THEN** it includes the description/body inputs, the editable-by-everyone checkbox, and the Disable button
- **AND** the checkbox's initial state reflects the current attribute

#### Scenario: Non-owner member sees content-only modal on everyone-editable skill

- **GIVEN** `copy-improver` is owned by U123 with `editableByAnyone: true` and member U789 opens the edit modal
- **WHEN** the modal renders
- **THEN** it includes the description/body inputs
- **AND** it does NOT include the editable-by-everyone checkbox
- **AND** it does NOT include the Disable button

#### Scenario: Edit button hidden when content not editable

- **GIVEN** `copy-improver` is owned by U123 with `editableByAnyone` absent/false and member U789 views the Home Tab
- **WHEN** the Skills section renders
- **THEN** the `copy-improver` row shows no Edit button for U789

#### Scenario: Edit button shown to member on everyone-editable skill

- **GIVEN** `copy-improver` is owned by U123 with `editableByAnyone: true` and member U789 views the Home Tab
- **WHEN** the Skills section renders
- **THEN** the `copy-improver` row shows an Edit button for U789

### Requirement: Setting editableByAnyone from the Home Tab

The Home Tab edit-submit handler SHALL persist the editable-by-everyone checkbox value only after re-checking `canManageUserSkill` for the submitting user. A submission from a user who cannot manage the skill SHALL NOT change `editableByAnyone` (the checkbox is not rendered for them; the handler also ignores any attempt defense-in-depth) while still allowing the permitted content edit to proceed.

#### Scenario: Owner enables everyone-editing via checkbox

- **GIVEN** owner U123 opens the edit modal for `copy-improver`, checks the editable-by-everyone box, and submits
- **WHEN** the submission is processed
- **THEN** the handler re-checks `canManageUserSkill("...", "U123", "U123")` (passes)
- **AND** persists `editableByAnyone: true` in `.meta.json`

#### Scenario: Owner disables everyone-editing via checkbox

- **GIVEN** owner U123 opens the edit modal for an everyone-editable `copy-improver`, unchecks the box, and submits
- **WHEN** the submission is processed
- **THEN** the handler persists `editableByAnyone: false` (or removes it)

#### Scenario: Member content edit does not alter the flag

- **GIVEN** member U789 edits the body of an everyone-editable `copy-improver` and submits
- **WHEN** the submission is processed
- **THEN** the new body is persisted
- **AND** `editableByAnyone` is left unchanged (the manage re-check fails, so no flag write)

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

### Requirement: Slack Action Handler for Skill Intents

The system SHALL register a Slack action handler matching `^clack_skill_action_\d+$` that decodes the action value to `{ sessionId, ref }`, restores the staged intent, re-checks permissions defense-in-depth, and applies the action atomically. On successful apply, the handler SHALL post a confirmation reply in the originating thread.

#### Scenario: Atomic apply per intent type

- **WHEN** the handler applies a staged intent
- **THEN** it writes `SKILL.md` and `.meta.json` together
- **AND** updates `.meta.json` only for disable/restore
- **AND** recursively removes the skill directory for delete

#### Scenario: Re-checks use the split predicates

- **WHEN** the handler re-checks permissions defense-in-depth
- **THEN** content edits re-check `canEditUserSkillContent` (with the skill's current `editableByAnyone`)
- **AND** a `skill_update` carrying an `editableByAnyone` change additionally re-checks `canManageUserSkill`
- **AND** disable/restore re-check `canManageUserSkill`
- **AND** delete re-checks `canDeleteUserSkill` (admin or owner only)

#### Scenario: Create intent applied

- **GIVEN** a staged `skill_create` intent for slug `copy-improver`
- **WHEN** the requester clicks the confirm button
- **THEN** the handler creates `data/user-skills/copy-improver/SKILL.md` with the frontmatter and body
- **AND** creates `data/user-skills/copy-improver/.meta.json` with `ownerUserId`, `createdAt`, `updatedAt` set to the same timestamp
- **AND** posts a confirmation in the thread

#### Scenario: Update intent applied

- **GIVEN** a staged `skill_update` intent for slug `copy-improver` with new body
- **WHEN** the requester clicks confirm
- **THEN** the handler overwrites `SKILL.md` with the new content
- **AND** sets `.meta.json.updatedAt` to the current timestamp
- **AND** preserves `ownerUserId`, `createdAt`, and `editableByAnyone`

#### Scenario: Update intent carrying flag change re-checks management

- **GIVEN** a staged `skill_update` intent that sets `editableByAnyone: true`, created when the caller could manage the skill
- **AND** the caller's role/ownership has changed so they can no longer manage it
- **WHEN** the button is clicked
- **THEN** the handler re-evaluates `canManageUserSkill` and rejects the flag write
- **AND** posts an ephemeral error explaining the missing permission

#### Scenario: Disable intent applied

- **GIVEN** a staged `skill_disable` intent for `copy-improver`
- **WHEN** the requester clicks confirm
- **THEN** the handler writes `.meta.json` with `disabledAt` set to the current timestamp
- **AND** does NOT touch `SKILL.md`
- **AND** preserves `editableByAnyone`
- **AND** the skill no longer appears in the prompt catalog on subsequent turns

#### Scenario: Restore intent applied

- **GIVEN** a staged `skill_restore` intent for a disabled `copy-improver`
- **WHEN** the requester clicks confirm
- **THEN** the handler writes `.meta.json` with `disabledAt` removed
- **AND** preserves `editableByAnyone`
- **AND** the skill reappears in the prompt catalog on subsequent turns

#### Scenario: Delete intent applied

- **GIVEN** a staged `skill_delete` intent for `copy-improver` and the clicking user is admin+
- **WHEN** the requester clicks confirm
- **THEN** the handler calls `deleteUserSkill` and the `data/user-skills/copy-improver/` directory is removed
- **AND** posts a confirmation in the thread
- **AND** the skill no longer appears in the prompt catalog or Home Tab on subsequent turns

#### Scenario: Delete intent defense-in-depth re-check

- **GIVEN** a staged `skill_delete` intent created when the clicker was admin
- **AND** the clicker's role has since dropped below admin
- **WHEN** the button is clicked
- **THEN** the handler re-evaluates `canDeleteUserSkill` and aborts without removing anything
- **AND** posts an ephemeral error explaining the missing permission

#### Scenario: Defense-in-depth content permission re-check

- **GIVEN** a staged `skill_update` content edit created when the caller could edit content
- **AND** the caller's role/ownership/flag basis has changed so they no longer can
- **WHEN** the button is clicked
- **THEN** the handler re-evaluates `canEditUserSkillContent(role, ownerId, callerId, editableByAnyone)` and rejects if it fails
- **AND** posts an ephemeral error explaining the missing permission

#### Scenario: Slug collision at apply time

- **GIVEN** a staged `skill_create` intent for slug `x`
- **AND** between staging and confirm, another user created a skill named `x`
- **WHEN** the button is clicked
- **THEN** the handler detects the collision and aborts without overwriting
- **AND** posts an error explaining the collision

### Requirement: Permission Predicates

The system SHALL expose the permission helpers `canCreateUserSkill`, `canEditUserSkillContent`, `canManageUserSkill`, and `canDeleteUserSkill` in `src/permissions.ts`. All helpers SHALL be pure (no I/O) so they can be used uniformly at the tool gate, handler defense-in-depth, and Home Tab visibility checks.

#### Scenario: canCreateUserSkill contract

- **WHEN** `canCreateUserSkill(role: UserRole): boolean` is called
- **THEN** it returns `true` for `member`, `dev`, `admin`, and `owner`

#### Scenario: canEditUserSkillContent contract

- **WHEN** `canEditUserSkillContent(role: UserRole, ownerUserId: string, callerUserId: string, editableByAnyone: boolean): boolean` gates editing a skill's description/body
- **THEN** it returns `true` when `role` is `admin` or `owner`, OR when `ownerUserId === callerUserId`, OR when `editableByAnyone === true` and `canCreateUserSkill(role)` is true (member or higher)

#### Scenario: canManageUserSkill contract

- **WHEN** `canManageUserSkill(role: UserRole, ownerUserId: string, callerUserId: string): boolean` gates disabling, restoring, and changing the `editableByAnyone` attribute
- **THEN** it returns `true` when `role` is `admin` or `owner`, OR when `ownerUserId === callerUserId`
- **AND** it is NOT affected by `editableByAnyone`

#### Scenario: canDeleteUserSkill contract

- **WHEN** `canDeleteUserSkill(role: UserRole): boolean` gates permanently deleting a skill
- **THEN** it returns `true` only when `role` is `admin` or `owner`
- **AND** it is NOT affected by skill ownership or `editableByAnyone` — a non-admin skill owner CANNOT delete

#### Scenario: Member can create

- **WHEN** `canCreateUserSkill("member")` is called
- **THEN** it returns `true`

#### Scenario: Owner can edit content of their own

- **WHEN** `canEditUserSkillContent("member", "U123", "U123", false)` is called
- **THEN** it returns `true`

#### Scenario: Non-owner member cannot edit content of a default skill

- **WHEN** `canEditUserSkillContent("member", "U123", "U999", false)` is called
- **THEN** it returns `false`

#### Scenario: Non-owner member can edit content of an everyone-editable skill

- **WHEN** `canEditUserSkillContent("member", "U123", "U999", true)` is called
- **THEN** it returns `true`

#### Scenario: Admin can edit any content

- **WHEN** `canEditUserSkillContent("admin", "U123", "U999", false)` is called
- **THEN** it returns `true`

#### Scenario: Owner can manage their own

- **WHEN** `canManageUserSkill("member", "U123", "U123")` is called
- **THEN** it returns `true`

#### Scenario: Non-owner member cannot manage even when editableByAnyone

- **GIVEN** the skill has `editableByAnyone: true`
- **WHEN** `canManageUserSkill("member", "U123", "U999")` is called
- **THEN** it returns `false`

#### Scenario: Admin can manage anything

- **WHEN** `canManageUserSkill("admin", "U123", "U999")` is called
- **THEN** it returns `true`

#### Scenario: Member cannot delete even their own skill

- **WHEN** `canDeleteUserSkill("member")` is called
- **THEN** it returns `false`

#### Scenario: Admin can delete

- **WHEN** `canDeleteUserSkill("admin")` is called
- **THEN** it returns `true`

#### Scenario: Owner can delete

- **WHEN** `canDeleteUserSkill("owner")` is called
- **THEN** it returns `true`

### Requirement: mtime-Keyed Body Cache

The system SHALL maintain a process-level cache for user-skill bodies keyed by `slug → { mtime, body }`. On every `load_skill` call against the `user-skills` pack, the implementation SHALL `statSync` the on-disk `SKILL.md`, compare `mtimeMs` against the cached entry, and re-read from disk on mismatch. Disabled skills SHALL be excluded from cache lookups (returned as "not found"). The cache SHALL be cleared on full lifecycle reloads.

#### Scenario: Fresh load reads from disk

- **GIVEN** no cache entry for slug `copy-improver`
- **WHEN** `load_skill({ pack: "user-skills", skill: "copy-improver" })` is called
- **THEN** the SKILL.md is read from disk
- **AND** the cache stores `(slug, mtime, body)`

#### Scenario: Repeat load with unchanged mtime returns cached body

- **GIVEN** the cache holds `(copy-improver, mtime=T1, body)`
- **AND** the file on disk still has mtime `T1`
- **WHEN** `load_skill` is called again
- **THEN** the cached body is returned without re-reading
- **AND** the cache is unchanged

#### Scenario: mtime mismatch triggers re-read

- **GIVEN** the cache holds `(copy-improver, mtime=T1, oldBody)`
- **AND** the file on disk has been written and now has mtime `T2`
- **WHEN** `load_skill` is called
- **THEN** the file is re-read
- **AND** the cache is updated to `(copy-improver, mtime=T2, newBody)`

#### Scenario: Disabled skill not loadable

- **GIVEN** `copy-improver` has `disabledAt` set
- **WHEN** `load_skill({ pack: "user-skills", skill: "copy-improver" })` is called
- **THEN** the tool returns an error identifying the skill as not found
- **AND** the cache is not populated

#### Scenario: Cache cleared on lifecycle reload

- **GIVEN** the cache holds entries for two enabled skills
- **WHEN** a lifecycle reload triggered by `config.json` change occurs
- **THEN** the cache is cleared
- **AND** the next `load_skill` call re-reads from disk

### Requirement: configWatcher Observability for User Skills

The system SHALL extend `startConfigWatcher` (in `src/configWatcher.ts`) to recursively watch `data/user-skills/` when `userSkills.enabled === true`. Change events SHALL clear the body cache for the affected slug (best-effort — if the path can't be resolved to a slug, the entire user-skills body cache is cleared) and log an INFO line. The watcher is best-effort; correctness of body freshness comes from the mtime check in `load_skill`.

#### Scenario: SKILL.md change clears cache entry

- **GIVEN** the watcher is running and the body cache holds an entry for `copy-improver`
- **WHEN** `data/user-skills/copy-improver/SKILL.md` is written to disk
- **THEN** the watcher fires and clears the cache entry for `copy-improver`
- **AND** logs an INFO line identifying the change

#### Scenario: New skill directory picked up by next discovery

- **GIVEN** the watcher is running
- **WHEN** `data/user-skills/new-skill/SKILL.md` is created
- **THEN** the watcher fires for the parent directory
- **AND** the next prompt-build discovery scan finds `new-skill`

### Requirement: Tool Name Validator Registration

The four new MCP tool names (`propose_skill_create`, `propose_skill_update`, `propose_skill_disable`, `propose_skill_restore`, `list_user_skills`) SHALL be added to `CLACK_CORE_TOOL_NAMES` in `src/tools/toolNameValidator.ts` so the validator does not reject them when assembling the tool list.

#### Scenario: Validator accepts new tool names

- **WHEN** the tool name validator is asked to validate the assembled tool list including the user-skills tools
- **THEN** all five names pass validation

### Requirement: User-skill metadata load is schema-driven

`readMeta` SHALL validate a user skill's `.meta.json` against a `UserSkillMeta` zod schema rather than the hand-rolled `isValidMetaShape` guard, preserving its graceful contract: a missing file, invalid JSON, or shape mismatch SHALL return `null`, never throw. The slug and description write-time rules (`validateSlug`, `validateDescription`) MAY be expressed as reusable `z.string()` constraints shared with the meta schema.

#### Scenario: Corrupt meta degrades to null

- **WHEN** a skill's `.meta.json` is absent, not valid JSON, or fails schema validation
- **THEN** `readMeta` returns `null` exactly as today

#### Scenario: Slug/description validation is unchanged

- **WHEN** a slug or description is validated at write time
- **THEN** the same inputs are accepted/rejected as before, and the `ValidationResult { ok; error? }` envelope is preserved

### Requirement: deleteUserSkill Storage Operation

The system SHALL expose a `deleteUserSkill(slug)` operation in `src/userSkills.ts` that permanently removes the entire `data/user-skills/<slug>/` directory and all of its contents. The operation SHALL validate the slug shape first and throw when the skill does not exist. It SHALL succeed on both enabled and disabled skills. Removal SHALL use an injectable recursive-remove dependency on `UserSkillsDeps`.

#### Scenario: Delete removes the directory

- **GIVEN** `data/user-skills/copy-improver/` exists with `SKILL.md` and `.meta.json`
- **WHEN** `deleteUserSkill("copy-improver")` is called
- **THEN** the entire `data/user-skills/copy-improver/` directory is removed, including `SKILL.md`, `.meta.json`, and any leftover `.tmp` files
- **AND** `userSkillExists("copy-improver")` returns `false`
- **AND** `discoverUserSkills()` no longer includes `copy-improver`
- **AND** `readUserSkill("copy-improver")` no longer returns it

#### Scenario: Removal is mockable in tests

- **GIVEN** a test supplies a mocked recursive-remove dependency on `UserSkillsDeps`
- **WHEN** `deleteUserSkill` runs
- **THEN** the removal goes through that mock

#### Scenario: Delete works on a disabled skill

- **GIVEN** `copy-improver` has `disabledAt` set in its `.meta.json`
- **WHEN** `deleteUserSkill("copy-improver")` is called
- **THEN** the directory is removed without error (a present `disabledAt` does not block deletion)

#### Scenario: Delete of a non-existent skill throws

- **WHEN** `deleteUserSkill("ghost")` is called and no such directory exists
- **THEN** the operation throws an error identifying the skill as not found

#### Scenario: Invalid slug rejected before any filesystem touch

- **WHEN** `deleteUserSkill("../escape")` is called
- **THEN** the operation throws (or returns a not-found error) without removing anything outside `data/user-skills/`

### Requirement: Skill body size cap

Every path that creates a user skill or replaces its body SHALL refuse a body longer than the effective cap (`userSkills.maxBodyChars`, default 30,000 characters, measured on the trimmed body). The refusal SHALL state the body's length and the cap. An update that does not replace the body, a disable and a restore SHALL succeed on a skill whose stored body is already over the cap, and such a skill SHALL still load through `load_skill`.

#### Scenario: Paths that enforce the cap

- **WHEN** a body over the cap reaches a create or body-replacing path
- **THEN** it is refused by `propose_skill_create`, by `propose_skill_update` when `body` is given, by the Home Tab create and edit modals (shown as an error on the body field), and by the storage operations `writeUserSkill` / `updateUserSkill`, which throw

#### Scenario: Disable, restore and load on an oversized skill

- **GIVEN** a skill whose stored body is already over the cap
- **WHEN** it is disabled, restored, or loaded through `load_skill`
- **THEN** each succeeds

#### Scenario: Refusal language by audience

- **WHEN** a cap refusal is shown
- **THEN** the Home Tab field errors go straight to Slack and go through `t()` (EN and FR)
- **AND** the tool errors are returned to Claude and stay English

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

### Requirement: Oversized skill owner notice

At boot and on soft restart, when at least one enabled skill's body is over the effective cap, the owner SHALL receive one DM naming each such skill with its length and the cap. The DM goes straight to Slack and SHALL go through `t()` (EN and FR).

#### Scenario: Owner told about oversized skills at boot

- **GIVEN** two enabled skills have bodies over the cap
- **WHEN** Clack boots, or soft-restarts
- **THEN** the owner receives one DM listing both skills with their lengths and the cap

#### Scenario: No notice when nothing is over the cap

- **GIVEN** no enabled skill's body is over the cap
- **WHEN** Clack boots
- **THEN** the owner receives no DM about skill sizes
