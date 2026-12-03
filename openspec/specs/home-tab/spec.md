# home-tab Specification

## Purpose
The bot's Slack Home Tab: a role-aware view of bot status, plugins, roles, settings, auto-respond rules, skills, scheduled messages, and investigations, with the buttons and modals that manage them. All its user-visible strings are localized.

## Requirements

### Requirement: Home Tab Event Handling

The system SHALL respond to Slack Home tab open events.

#### Scenario: Register home tab handler
- **WHEN** the Slack app initializes
- **THEN** register a handler for `app_home_opened` events

#### Scenario: Update home view on open
- **GIVEN** a user opens the bot's Home tab
- **WHEN** the `app_home_opened` event fires
- **THEN** the system builds a view based on user's role
- **AND** publishes the view via `views.publish`

### Requirement: Status Section

The system SHALL display bot status information to all users.

#### Scenario: Show repository status filtered by role
- **WHEN** building the status section
- **THEN** list only repositories the current user has read access to
- **AND** show their names and descriptions

#### Scenario: Show access tags for dev+ users
- **GIVEN** the current user has the dev role or higher
- **WHEN** displaying a repository in the status section
- **THEN** show access level tags below each repo (e.g., `read: all · write: dev+`)
- **AND** for read-only repos (no write access defined), show `read-only`

#### Scenario: Hide access tags for members
- **GIVEN** the current user has the member role
- **WHEN** displaying repositories in the status section
- **THEN** show only repo names and descriptions without access tags

#### Scenario: Show MCP server status
- **GIVEN** MCP servers are configured
- **WHEN** building the status section
- **THEN** list connected MCP servers
- **AND** indicate connection status for each

#### Scenario: No MCP servers configured
- **GIVEN** no MCP servers are configured
- **WHEN** building the status section
- **THEN** show "No MCP servers configured" or omit the section

### Requirement: Plugin Error Banner

The Home Tab `Status > Plugins` section SHALL render an error banner immediately beneath any plugin row whose `PluginLoadResult.errors` array is non-empty. Each entry in `errors[]` SHALL be rendered as a distinct visual line beneath the plugin name, prefixed with a warning indicator.

The banner SHALL be visible to admins and owners. Non-admin home views SHALL NOT render the banner regardless of the underlying plugin state.

#### Scenario: Plugin with single error shows banner

- **GIVEN** the current user is an admin or owner
- **AND** the trivia plugin's `PluginLoadResult.errors` equals `["Trivia requires the cron scheduler."]`
- **WHEN** the Home Tab is rendered
- **THEN** the `Status > Plugins` section includes a row for `trivia`
- **AND** an error banner directly beneath that row containing the reason text
- **AND** the banner is visually distinguishable (warning icon or color)

#### Scenario: Plugin with multiple errors shows multi-line banner

- **GIVEN** the current user is an admin or owner
- **AND** a plugin's `errors` array contains two strings `["reason A", "reason B"]`
- **WHEN** the Home Tab is rendered
- **THEN** the banner beneath that plugin's row renders both reasons as separate lines in original call order

#### Scenario: Plugin with no errors shows no banner

- **GIVEN** the current user is an admin or owner
- **AND** a plugin's `errors` array is empty
- **WHEN** the Home Tab is rendered
- **THEN** the plugin row appears with no banner beneath it
- **AND** the row shows its usual healthy status

#### Scenario: Non-admin does not see banner

- **GIVEN** the current user is a dev or member (not admin/owner)
- **AND** a loaded plugin has non-empty `errors`
- **WHEN** the Home Tab is rendered
- **THEN** the plugin error banner is NOT rendered
- **AND** the user's view of the Home Tab is unchanged from a successful plugin load

### Requirement: Help Section

The system SHALL display help information to all users.

#### Scenario: Show usage instructions
- **WHEN** building the help section
- **THEN** display how to trigger the bot
- **AND** list available trigger methods (reactions, DMs, mentions)
- **AND** indicate which methods are enabled

### Requirement: Role Badge Display

The system SHALL show users their assigned role.

#### Scenario: Show role for admin/dev/owner
- **GIVEN** the user has a role (owner, admin, or dev)
- **WHEN** building the home view
- **THEN** display a role badge at the top (e.g., "Your Role: Admin")

#### Scenario: Hide role for regular members
- **GIVEN** the user has no assigned role
- **WHEN** building the home view
- **THEN** do not display any role badge

### Requirement: Ownership Claim UI

The system SHALL display an ownership claim option when appropriate.

#### Scenario: Show claim button (unclaimed)
- **GIVEN** no owner exists
- **WHEN** any user views the Home tab
- **THEN** display a "Claim Ownership" button

#### Scenario: Show claim button (disabled owner)
- **GIVEN** an owner exists but is disabled
- **AND** the current user is an admin
- **WHEN** admin views the Home tab
- **THEN** display a "Claim Ownership" button
- **AND** show a message explaining the owner is inactive

#### Scenario: Handle claim button click
- **WHEN** user clicks "Claim Ownership"
- **THEN** set the user as owner via roles system
- **AND** refresh the Home tab view

### Requirement: Role Management Section

The system SHALL display role management controls to admins and owner.

#### Scenario: Hide from non-admins
- **GIVEN** the user is not an admin or owner
- **WHEN** building the home view
- **THEN** do not include the role management section

#### Scenario: Show current roles
- **GIVEN** the user is an admin or owner
- **WHEN** building the role management section
- **THEN** display the current owner
- **AND** list all admins
- **AND** list all devs

#### Scenario: Add admin button
- **GIVEN** the user is an admin or owner
- **WHEN** viewing role management
- **THEN** display an "Add Admin" button
- **AND** clicking opens a user selector modal

#### Scenario: Remove admin button
- **GIVEN** the user is an admin or owner
- **AND** there are admins listed (excluding owner)
- **WHEN** viewing role management
- **THEN** display remove buttons next to each admin

#### Scenario: Add dev button
- **GIVEN** the user is an admin or owner
- **WHEN** viewing role management
- **THEN** display an "Add Dev" button
- **AND** clicking opens a user selector modal

#### Scenario: Remove dev button
- **GIVEN** the user is an admin or owner
- **AND** there are devs listed
- **WHEN** viewing role management
- **THEN** display remove buttons next to each dev

### Requirement: Transfer Ownership UI

The system SHALL allow the owner to transfer ownership.

#### Scenario: Show transfer button to owner
- **GIVEN** the current user is the owner
- **WHEN** viewing role management
- **THEN** display a "Transfer Ownership" button

#### Scenario: Hide transfer from non-owners
- **GIVEN** the current user is an admin but not owner
- **WHEN** viewing role management
- **THEN** do not display the transfer button

#### Scenario: Handle transfer button click
- **WHEN** owner clicks "Transfer Ownership"
- **THEN** open a modal with user selector
- **AND** allow selecting a target user

#### Scenario: Execute transfer
- **WHEN** owner confirms transfer in modal
- **THEN** validate target is not disabled
- **AND** transfer ownership via roles system
- **AND** refresh the Home tab view

### Requirement: User Selection Modals

The system SHALL provide modals for selecting users.

#### Scenario: Open add admin modal
- **WHEN** admin clicks "Add Admin"
- **THEN** open a modal with user selector
- **AND** filter out users already admins

#### Scenario: Open add dev modal
- **WHEN** admin clicks "Add Dev"
- **THEN** open a modal with user selector
- **AND** filter out users already devs

#### Scenario: Handle modal submission
- **WHEN** user submits the selection modal
- **THEN** extract selected user IDs
- **AND** perform the appropriate role action
- **AND** refresh the Home tab

### Requirement: Settings Section
The system SHALL display a Settings section on the Home tab for all users.

#### Scenario: Settings button displayed
- **WHEN** building the home view for any user
- **THEN** display a "Settings" button in the Home tab
- **AND** clicking opens a Settings modal

### Requirement: Settings Modal
The system SHALL provide a modal for users to manage their personal preferences. The settings modal shows the reaction delivery preference instead of the DM opt-out toggle. When enabled plugins have registered personal preferences, the modal SHALL additionally render a section per such plugin below the core preference fields, and on submit SHALL persist both the core fields and the plugin-contributed fields in a single save.

#### Scenario: Open settings modal
- **WHEN** a user opens the settings modal
- **THEN** the modal shows a "Reaction delivery" radio button group
- **AND** options are: "Direct Message" ("Get a private DM thread to refine before sharing.") and "Thread" ("Answer posted directly in the channel thread.")
- **AND** pre-selects the user's current `reactionDelivery` preference (default: "dm")

#### Scenario: Plugin preference sections rendered
- **WHEN** a user opens the settings modal
- **AND** one or more enabled plugins have registered personal preferences
- **THEN** the modal shows a section per such plugin below the core preference fields
- **AND** each section renders a control per declared field, pre-selecting the user's stored value or the field default
- **AND** plugin field labels are localized in the user's language

#### Scenario: No plugin sections when none registered
- **WHEN** a user opens the settings modal
- **AND** no enabled plugin has registered personal preferences
- **THEN** the modal shows only the core preference fields, identical to before

#### Scenario: Settings always shown
- **WHEN** a user views the Home Tab
- **THEN** the Settings section is always shown (not conditional on config)
- **AND** the settings button opens the modal regardless of any config value

#### Scenario: Save preferences
- **WHEN** user submits the Settings modal
- **THEN** the system persists the updated core preferences via user preferences storage
- **AND** persists any plugin-contributed preference values into the user-preferences `plugins` fold in the same save
- **AND** confirms the change (modal closes successfully)

#### Scenario: Save failure fails soft
- **WHEN** the Settings modal submit encounters a persistence error (store write failure)
- **THEN** the error is logged and the submit handler does not throw
- **AND** stored preferences are not left partially written or corrupted

### Requirement: Migration Status Banner

The system SHALL display a migration status banner on the Home tab when migrations are pending or failed.

#### Scenario: Show error banner on failed migration
- **WHEN** a migration has failed (e.g., admin DM timeout, Claude execution error)
- **AND** any user opens the Home tab
- **THEN** display a warning banner at the top of the Home tab describing the migration failure
- **AND** include the migration name and error summary

#### Scenario: Show error banner to admin with action guidance
- **WHEN** a migration has failed
- **AND** an admin or owner opens the Home tab
- **THEN** display the warning banner with guidance on how to resolve the issue
- **AND** suggest contacting the Clack operator or checking logs

#### Scenario: No banner when migrations are healthy
- **WHEN** no migrations are pending or failed
- **AND** a user opens the Home tab
- **THEN** do not display any migration-related banner

### Requirement: Configuration Section Display

The system SHALL display a summary Configuration section on the Home tab for users with config edit permissions, showing one line per role directory.

#### Scenario: Show role directories with file counts
- **GIVEN** the user has config edit permissions (admin or owner)
- **WHEN** building the Configuration section
- **THEN** display one line per role directory (`user/`, `dev/`, `admin/`, `owner/`)
- **AND** each line shows the count of default files and custom files (e.g., `user/ — 5 default, 2 custom`)
- **AND** directories with no files in either tier are omitted

#### Scenario: Show repo instruction files
- **GIVEN** repositories are configured
- **WHEN** building the Configuration section
- **THEN** display one line per repository showing its instruction files and their status
- **AND** repo lines appear after role directory lines

#### Scenario: Show chat hint
- **GIVEN** the user views the Configuration section
- **WHEN** the directory summary has been rendered
- **THEN** display a context hint directing the user to chat with Clack to view or update configuration files

#### Scenario: Show admin config tools hint for admin users
- **WHEN** building the Home Tab for a user with admin or owner role
- **THEN** display a context block in the Configuration section noting that core config files (config.json, mcp.json, .env, tool mappings) can be edited by asking in a conversation

#### Scenario: Hide from non-editors
- **GIVEN** the user does not have config edit permissions
- **WHEN** building the home view
- **THEN** do not include the Configuration section

### Requirement: Auto-Respond Section

The system SHALL display an Auto-Respond management section on the Home Tab for admin and owner users.

#### Scenario: Show section to admins
- **GIVEN** the current user is an admin or owner
- **WHEN** building the home view
- **THEN** display the Auto-Respond section with current rules and an "Add Rule" button

#### Scenario: Hide section from non-admins
- **GIVEN** the current user is a dev or member
- **WHEN** building the home view
- **THEN** do NOT include the Auto-Respond section

#### Scenario: Display rules list
- **WHEN** auto-respond rules exist
- **THEN** display each rule showing its channels as `<#channelId>` mrkdwn references and user filters as `<@userId>` mrkdwn references (Slack resolves these to display names automatically)
- **AND** each rule has an [Edit] accessory button
- **AND** disabled rules are visually distinguished (e.g., "paused" label)

#### Scenario: Empty state
- **WHEN** no auto-respond rules exist
- **THEN** display a message indicating no rules are configured
- **AND** show the "Add Rule" button

### Requirement: Add Rule Modal

The system SHALL provide a modal for creating auto-respond rules.

#### Scenario: Open add rule modal
- **WHEN** an admin clicks "Add Rule"
- **THEN** open a modal with:
  - A `multi_conversations_select` element with filter `{ include: ["public", "private"], exclude_bot_users: true }` for choosing channels
  - A `multi_users_select` element for optional user/bot filtering
  - A keywords text input (comma-separated, optional)
  - An extra context multiline text input (optional)
  - An attention-level `static_select` (optional) offering the four settable rungs plus a default choice
  - A context note reminding the admin that the bot must be a member of selected channels

#### Scenario: Submit add rule modal
- **WHEN** an admin submits the add rule modal with valid channels
- **THEN** the system creates a new enabled rule with the selected channels, user filters, keywords, extra context, and attention level
- **AND** refreshes the Home Tab

#### Scenario: Add rule save fails
- **WHEN** an admin submits the add rule modal and saving the rule fails
- **THEN** the modal stays open with a localized save-failure error on the channels field
- **AND** no rule is created

### Requirement: Edit Rule Modal

The system SHALL provide a modal for editing existing auto-respond rules.

#### Scenario: Open edit rule modal
- **WHEN** an admin clicks "Edit" on a rule
- **THEN** open a modal pre-populated with the rule's current channels, user filters, keywords, extra context, and attention level
- **AND** include Enable/Disable and Delete actions at the bottom of the modal

#### Scenario: Submit edit rule modal
- **WHEN** an admin submits the edit rule modal
- **THEN** the system updates the rule, including its attention level
- **AND** refreshes the Home Tab

#### Scenario: Edit rule save fails
- **WHEN** an admin submits the edit rule modal and saving the rule fails
- **THEN** the modal stays open with a localized save-failure error on the channels field

### Requirement: Toggle and Delete Rule Actions

The system SHALL support toggling and deleting rules from the edit modal.

#### Scenario: Toggle rule enabled state
- **WHEN** an admin clicks the enable/disable button in the edit modal
- **THEN** the system toggles the rule's enabled state
- **AND** refreshes the modal and Home Tab

#### Scenario: Delete rule
- **WHEN** an admin clicks "Delete" in the edit modal and confirms
- **THEN** the system removes the rule
- **AND** closes the modal and refreshes the Home Tab

### Requirement: Skills Section in Home Tab

When `userSkills.enabled === true`, the Home Tab SHALL render a "Skills" section between the existing Configurations section and the Schedules section, with a header, a "+ Create skill" button visible to every user permitted by `canCreateUserSkill(role)` (member+), and one row per user skill (enabled and disabled), alphabetized by slug. When `userSkills.enabled === false`, the Skills section SHALL NOT render.

#### Scenario: Section header describes the skills
- **GIVEN** `userSkills.enabled === true`
- **WHEN** the Home Tab renders the Skills section
- **THEN** it shows a header "Skills" with a short description ("Org-authored skills available to Claude in every session")

#### Scenario: Skill row content
- **GIVEN** `userSkills.enabled === true` and a user skill exists
- **WHEN** the Home Tab renders its row
- **THEN** the row shows the slug as the row title
- **AND** the frontmatter `description` as the row body (truncated to a sensible Slack-display length)
- **AND** an "Owner: @userId" badge (rendered as a Slack mention)
- **AND** a "(disabled)" badge when the skill is disabled
- **AND** an "Edit" button visible to viewers permitted by `canEditUserSkill(role, ownerUserId, callerUserId)`

#### Scenario: Section hidden when feature disabled

- **GIVEN** `userSkills.enabled === false`
- **WHEN** any user opens the Home Tab
- **THEN** the rendered view contains no "Skills" header or block

#### Scenario: Section visible when feature enabled, even with no skills

- **GIVEN** `userSkills.enabled === true` and no user skills exist
- **WHEN** a member opens the Home Tab
- **THEN** the rendered view contains the "Skills" header
- **AND** the "+ Create skill" button is visible
- **AND** no skill rows are rendered (an empty-state message such as "No user skills yet" is shown instead)

#### Scenario: Member sees create button

- **GIVEN** `userSkills.enabled === true` and the viewer has role `member`
- **WHEN** the Home Tab is rendered
- **THEN** the "+ Create skill" button is present

#### Scenario: Owner sees Edit on their own skill row, Disable in the modal

- **GIVEN** `copy-improver` is owned by U123 and is enabled
- **WHEN** U123 opens the Home Tab and opens the `copy-improver` Edit modal
- **THEN** the row shows an "Edit" button
- **AND** the Edit modal shows a "Disable" button

#### Scenario: Non-admin owner does not see a Delete button in the modal

- **GIVEN** `copy-improver` is owned by U123 (role `member`) and the viewer is U123
- **WHEN** U123 opens the `copy-improver` Edit modal
- **THEN** the modal shows "Disable" but NOT "Delete"

#### Scenario: Admin sees a Delete button with confirmation in the modal

- **GIVEN** the viewer has role `admin`
- **WHEN** the admin opens the Edit modal for any skill
- **THEN** the modal shows a "Delete" button
- **AND** clicking it presents a native confirmation dialog before the delete is applied

#### Scenario: Non-owner non-admin does not see the Edit button on someone else's skill

- **GIVEN** `copy-improver` is owned by U123 and the viewer is U999 (member, non-owner)
- **WHEN** U999 opens the Home Tab
- **THEN** the `copy-improver` row shows no "Edit" button

#### Scenario: Disabled skill shows Restore instead of Disable in the modal

- **GIVEN** `meeting-notes` has `disabledAt` set
- **WHEN** a user with manage permission opens its Edit modal
- **THEN** the row shows a "(disabled)" badge
- **AND** the modal shows a "Restore" button (not "Disable")

#### Scenario: Delete confirmed removes the skill and refreshes the view

- **GIVEN** an admin opens the `copy-improver` Edit modal, clicks "Delete", and confirms the dialog
- **WHEN** the action is handled
- **THEN** `data/user-skills/copy-improver/` is permanently removed
- **AND** the refreshed Home view no longer shows a `copy-improver` row

#### Scenario: Skills section is alphabetized

- **GIVEN** three enabled skills `zebra`, `apple`, `mango`
- **WHEN** the Home Tab renders the Skills section
- **THEN** rows appear in order: `apple`, `mango`, `zebra`

### Requirement: Skill Lifecycle Controls in Edit Modal

The skill Edit modal SHALL host the lifecycle controls, gated by role: a "Disable" button (on enabled skills) and a "Restore" button (on disabled skills), visible when `canManageUserSkill(role, ownerUserId, callerUserId)` (owner or admin+); and a "Delete" button visible ONLY when `canDeleteUserSkill(role)` (admin or owner), shown for both enabled and disabled skills.

#### Scenario: Delete button carries a permanent-deletion confirmation
- **GIVEN** the viewer is permitted by `canDeleteUserSkill(role)`
- **WHEN** the Edit modal renders the "Delete" button for an enabled or disabled skill
- **THEN** the button carries a native Slack confirmation dialog warning that deletion is permanent and irreversible
- **AND** on confirm, the skill directory is removed permanently and the Home view is refreshed

#### Scenario: Manage permission shows Disable or Restore
- **GIVEN** the viewer is permitted by `canManageUserSkill(role, ownerUserId, callerUserId)` (owner or admin+)
- **WHEN** the viewer opens a skill's Edit modal
- **THEN** the modal shows "Disable" for an enabled skill and "Restore" for a disabled skill

### Requirement: Create Skill Modal

The "+ Create skill" button SHALL open a Slack modal with three inputs: "Name", "When to use", and "Body". Submission SHALL validate the name client-side (slug regex) and re-validate server-side. On success, the modal SHALL close and a confirmation message SHALL be posted as an ephemeral notification to the requester. The created skill SHALL appear in the next Home Tab render.

#### Scenario: Create modal inputs
- **WHEN** a user clicks "+ Create skill"
- **THEN** the modal shows a "Name" plain-text input (placeholder describing the slug rules, max 64 chars)
- **AND** a "When to use" plain-text input (multiline, max 1024 chars) that maps to the frontmatter `description`
- **AND** a "Body" plain-text input (multiline) that maps to the SKILL.md body

#### Scenario: Successful create from Home Tab

- **GIVEN** a member clicks "+ Create skill"
- **AND** fills in `name: copy-improver`, valid description, and body
- **AND** submits
- **THEN** the modal closes
- **AND** `data/user-skills/copy-improver/SKILL.md` and `.meta.json` are written with `ownerUserId` set to the submitter
- **AND** an ephemeral confirmation is shown to the submitter

#### Scenario: Invalid slug surfaces inline error

- **WHEN** the user enters `name: Bad-Name` and submits
- **THEN** the modal stays open with an inline error on the Name field identifying the slug rules

#### Scenario: Slug collision surfaces inline error

- **GIVEN** `copy-improver` already exists
- **WHEN** the user submits a create modal with `name: copy-improver`
- **THEN** the modal stays open with an inline error identifying the collision

### Requirement: Edit Skill Modal

The "Edit" button SHALL open a Slack modal pre-populated with the current skill's name (read-only, disabled), description, and body. The submitter SHALL be able to change description and body but NOT name. On submit, the SKILL.md and `.meta.json` are updated atomically and `updatedAt` is refreshed. The button SHALL be available only when `canEditUserSkill(role, ownerUserId, callerUserId)` is `true`.

#### Scenario: Owner edits description and body

- **GIVEN** U123 owns `copy-improver` and opens the Edit modal
- **WHEN** they change the description and body, then submit
- **THEN** the SKILL.md is overwritten with the new content
- **AND** `.meta.json.updatedAt` is updated
- **AND** `ownerUserId` and `createdAt` are preserved
- **AND** the next Home Tab render shows the updated description

#### Scenario: Name field is read-only

- **WHEN** the Edit modal is rendered
- **THEN** the Name field is displayed but cannot be modified

#### Scenario: Submission re-checks permission

- **GIVEN** an edit modal was opened by U123 (the owner)
- **AND** between open and submit, ownership was reassigned (or the caller lost admin role)
- **WHEN** the modal is submitted
- **THEN** the handler re-evaluates `canEditUserSkill` and rejects with an inline error if it fails

### Requirement: Disable and Restore Buttons

The "Disable" button SHALL set `disabledAt` to the current timestamp in `.meta.json` after a confirmation step (either a small inline confirm card or a modal — implementation choice consistent with existing destructive Home Tab actions). The "Restore" button SHALL clear `disabledAt` without confirmation (it is non-destructive). Both SHALL be permission-gated identically to Edit.

#### Scenario: Disable confirms then applies

- **WHEN** a permitted user clicks "Disable" on `copy-improver`
- **THEN** a confirmation prompt is shown
- **WHEN** the user confirms
- **THEN** `.meta.json.disabledAt` is set
- **AND** the next Home Tab render shows the skill with a "(disabled)" badge and a "Restore" button

#### Scenario: Restore applies immediately

- **WHEN** a permitted user clicks "Restore" on a disabled skill
- **THEN** `.meta.json.disabledAt` is removed
- **AND** the next Home Tab render shows the skill in its enabled form

### Requirement: Scheduled Messages Section

The system SHALL display two distinct Scheduled Messages subsections on the Home Tab: **"Scheduled Messages"** for user-created cron jobs (where `pluginManaged !== true`) and **"Plugin Scheduled Messages"** for plugin-managed cron jobs (where `pluginManaged === true`). When `config.cron.userSchedules` is `false`, the "Scheduled Messages" subsection SHALL NOT be rendered for any user role, regardless of whether matching jobs exist on disk.

#### Scenario: Both subsections render when user schedules are enabled
- **GIVEN** `config.cron.userSchedules` is `true`
- **WHEN** the Home Tab is built
- **THEN** both subsections render according to their own visibility rules
- **AND** "Scheduled Messages" visibility and management controls follow the existing rules (admin sees all, non-admin sees own, with Enable/Disable, Delete, and Edit-modal controls)

#### Scenario: Admin sees all user-created scheduled messages in the first subsection

- **GIVEN** the current user is an admin or owner
- **WHEN** building the home view
- **AND** at least one cron job exists with `pluginManaged !== true`
- **THEN** display the "Scheduled Messages" subsection with all such cron jobs
- **AND** each job shows: target channel, schedule description (human-readable), creator, last run status
- **AND** when a job has a `name`, the row text starts with `*<name>* — `
- **AND** each job has [Disable]/[Enable] and [Delete] buttons (plus the Edit modal entry point)

#### Scenario: Non-admin sees own user-created scheduled messages

- **GIVEN** the current user is a dev or member
- **WHEN** building the home view
- **AND** the user has created cron jobs (with `pluginManaged !== true`)
- **THEN** display the "Scheduled Messages" subsection with only their own jobs
- **AND** when a job has a `name`, the row text starts with `*<name>* — `
- **AND** each job has [Disable]/[Enable] and [Delete] buttons

#### Scenario: Admin sees all plugin-managed scheduled messages in the second subsection

- **GIVEN** the current user is an admin or owner
- **WHEN** building the home view
- **AND** at least one cron job exists with `pluginManaged === true`
- **THEN** display the "Plugin Scheduled Messages" subsection with all such jobs
- **AND** each row shows: target channel, schedule description (human-readable), the `plugin` name, last run status
- **AND** when a job has a `name` (set by the plugin via `reconcileCronJobs`), the row text starts with `*<name>* — `
- **AND** each row has a single [Disable]/[Enable] button
- **AND** each row does NOT have a [Delete] button
- **AND** each row does NOT have an Edit affordance
- **AND** the subsection includes a one-line hint pointing to the relevant config section (e.g. "Manage in data/config.json under trivia.games")

#### Scenario: Non-admin does NOT see plugin-managed scheduled messages

- **GIVEN** the current user is a dev or member (not admin/owner)
- **WHEN** building the home view
- **THEN** the "Plugin Scheduled Messages" subsection is NOT displayed regardless of plugin-managed jobs existing

#### Scenario: No user-created scheduled messages

- **GIVEN** the user has no visible cron jobs with `pluginManaged !== true`
- **WHEN** building the home view
- **THEN** the "Scheduled Messages" subsection is NOT displayed
- **AND** the "Plugin Scheduled Messages" subsection (if any) is rendered independently

#### Scenario: No plugin-managed scheduled messages

- **GIVEN** no cron jobs exist with `pluginManaged === true`
- **WHEN** building the home view
- **THEN** the "Plugin Scheduled Messages" subsection is NOT displayed
- **AND** the "Scheduled Messages" subsection (if any) is rendered independently

#### Scenario: Toggle scheduled message from Home Tab

- **WHEN** an admin clicks [Enable] or [Disable] on a scheduled message (either subsection)
- **THEN** the system toggles the job's enabled state
- **AND** refreshes the Home Tab view

#### Scenario: Delete scheduled message from Home Tab

- **WHEN** an admin clicks [Delete] on a user-created scheduled message
- **THEN** the system deletes the cron job
- **AND** refreshes the Home Tab view

#### Scenario: Delete control absent for plugin-managed messages

- **WHEN** an admin views the "Plugin Scheduled Messages" subsection
- **THEN** no [Delete] button is rendered on any row
- **AND** even if the client somehow submits a delete action for a `pluginManaged === true` job, the server-side handler rejects the action with an error

#### Scenario: Non-admin manages own user-created messages

- **WHEN** a non-admin clicks [Enable]/[Disable] or [Delete] on their own user-created scheduled message
- **THEN** the system performs the action
- **AND** refreshes the Home Tab view

#### Scenario: Scheduled Messages subsection hidden when user schedules disabled

- **GIVEN** `config.cron.userSchedules` is `false`
- **WHEN** any user opens the Home Tab
- **THEN** the "Scheduled Messages" (user-created) subsection SHALL NOT be displayed
- **AND** the "Plugin Scheduled Messages" subsection renders according to its own admin-only rule (unaffected by `userSchedules`)

#### Scenario: Admin sees all user-created scheduled messages in the first subsection

- **GIVEN** the current user is an admin or owner
- **AND** `config.cron.userSchedules` is `true`
- **WHEN** building the home view
- **AND** at least one cron job exists with `pluginManaged !== true`
- **THEN** display the "Scheduled Messages" subsection with all such cron jobs
- **AND** each job shows: target channel, schedule description (human-readable), creator, last run status
- **AND** when a job has a `name`, the row text starts with `*<name>* — `
- **AND** each job has [Disable]/[Enable] and [Delete] buttons (plus the Edit modal entry point)

#### Scenario: Non-admin sees own user-created scheduled messages

- **GIVEN** the current user is a dev or member
- **AND** `config.cron.userSchedules` is `true`
- **WHEN** building the home view
- **AND** the user has created cron jobs (with `pluginManaged !== true`)
- **THEN** display the "Scheduled Messages" subsection with only their own jobs
- **AND** when a job has a `name`, the row text starts with `*<name>* — `
- **AND** each job has [Disable]/[Enable] and [Delete] buttons

#### Scenario: Admin sees all plugin-managed scheduled messages in the second subsection

- **GIVEN** the current user is an admin or owner
- **WHEN** building the home view
- **AND** at least one cron job exists with `pluginManaged === true`
- **THEN** display the "Plugin Scheduled Messages" subsection with all such jobs
- **AND** each row shows: target channel, schedule description (human-readable), the `plugin` name, last run status
- **AND** when a job has a `name` (set by the plugin via `reconcileCronJobs`), the row text starts with `*<name>* — `
- **AND** each row has a single [Disable]/[Enable] button
- **AND** each row does NOT have a [Delete] button
- **AND** each row does NOT have an Edit affordance
- **AND** the subsection includes a one-line hint pointing to the relevant config section (e.g. "Manage in data/config.json under trivia.games")

#### Scenario: Non-admin does NOT see plugin-managed scheduled messages

- **GIVEN** the current user is a dev or member (not admin/owner)
- **WHEN** building the home view
- **THEN** the "Plugin Scheduled Messages" subsection is NOT displayed regardless of plugin-managed jobs existing

#### Scenario: No user-created scheduled messages

- **GIVEN** the user has no visible cron jobs with `pluginManaged !== true`
- **AND** `config.cron.userSchedules` is `true`
- **WHEN** building the home view
- **THEN** the "Scheduled Messages" subsection is NOT displayed
- **AND** the "Plugin Scheduled Messages" subsection (if any) is rendered independently

#### Scenario: No plugin-managed scheduled messages

- **GIVEN** no cron jobs exist with `pluginManaged === true`
- **WHEN** building the home view
- **THEN** the "Plugin Scheduled Messages" subsection is NOT displayed
- **AND** the "Scheduled Messages" subsection (if any) is rendered independently

#### Scenario: Toggle scheduled message from Home Tab

- **WHEN** an admin clicks [Enable] or [Disable] on a scheduled message (either subsection)
- **THEN** the system toggles the job's enabled state
- **AND** refreshes the Home Tab view

#### Scenario: Delete scheduled message from Home Tab

- **WHEN** an admin clicks [Delete] on a user-created scheduled message
- **THEN** the system deletes the cron job
- **AND** refreshes the Home Tab view

#### Scenario: Delete control absent for plugin-managed messages

- **WHEN** an admin views the "Plugin Scheduled Messages" subsection
- **THEN** no [Delete] button is rendered on any row
- **AND** even if the client somehow submits a delete action for a `pluginManaged === true` job, the server-side handler rejects the action with an error

#### Scenario: Non-admin manages own user-created messages

- **WHEN** a non-admin clicks [Enable]/[Disable] or [Delete] on their own user-created scheduled message
- **THEN** the system performs the action
- **AND** refreshes the Home Tab view

#### Scenario: Job display format

- **WHEN** rendering a cron job in either Home Tab subsection
- **THEN** display the job as: channel name, human-readable schedule (e.g., "Every day at 9:00 AM ET")
- **AND** when the job has a `name`, prepend `*<name>* — ` (with the name passed through the mrkdwn-escape helper) to the row text
- **AND** when the job has no `name`, render the row without any name prefix (unchanged from pre-change behavior)
- **AND** for user-created jobs, include the creator mention
- **AND** for plugin-managed jobs, include the owning plugin name instead of a creator mention
- **AND** if the job has `lastRunStatus: "error"`, show a warning indicator
- **AND** if the job has `lastRunStatus: "skipped"`, show a distinct "skipped" indicator (neutral, not a warning)
- **AND** if the job is disabled, show a "paused" label
- **AND** if the job is `oneShot`, show a "one-time" label
- **AND** `skipConditions` is NOT rendered inline on the row — it is only visible inside the edit modal (user-created jobs only)
- **AND** the entire row text SHALL remain a single line (no manual line breaks)

#### Scenario: Edit modal exposes name as a required field

- **WHEN** an admin, an owner, or the job's creator opens the scheduled-message edit modal for a user-created job (matching the existing enable/disable/delete permission gate)
- **THEN** the modal includes a `cron_name_block` plain-text input at the top
- **AND** the input is required
- **AND** the input's `initial_value` is the stored `job.name` when present, otherwise empty
- **AND** the input's label, placeholder, and hint are sourced from the i18n dictionary
- **AND** submitting the modal with a non-empty name updates the job's `name` field
- **AND** submitting the modal with an empty (whitespace-only) name displays a block-level validation error and the modal stays open

#### Scenario: Edit modal exposes skipConditions

- **WHEN** an admin, an owner, or the job's creator opens the scheduled-message edit modal for a user-created job (matching the existing enable/disable/delete permission gate)
- **THEN** the modal includes a multi-line input for `skipConditions` pre-filled with the stored value (empty when unset)
- **AND** submitting the modal with a non-empty value updates the job's `skipConditions`
- **AND** submitting the modal with an empty value clears the job's `skipConditions`
- **AND** the Home Tab refreshes to reflect the change

#### Scenario: Edit modal does NOT open for plugin-managed jobs

- **WHEN** any user attempts to open the scheduled-message edit modal for a job where `pluginManaged === true`
- **THEN** the request SHALL be rejected
- **AND** the modal is not displayed
- **AND** the Home Tab refreshes without changes (defensive: the UI does not surface an Edit affordance for these jobs in the first place)

#### Scenario: Non-admin non-creator cannot edit

- **WHEN** a non-admin user who did not create the job attempts to edit `skipConditions` on it
- **THEN** the edit action SHALL be rejected (the UI does not expose the edit control for such users, and any direct submission is rejected server-side)

#### Scenario: skipConditions edited only through the modal
- **WHEN** a user-created job's row is rendered
- **THEN** its `skipConditions` is NOT rendered inline on the Home Tab row
- **AND** admins and creators edit the field through the scheduled-message edit modal, which pre-fills the stored value

### Requirement: Plugin Scheduled Messages Are Read-Only

Rows in the "Plugin Scheduled Messages" subsection SHALL be visible to admins and owners only and SHALL be read-only, with a single Enable/Disable button (the admin-override). There SHALL be NO Edit and NO Delete control on these rows. The subsection's visibility SHALL be unaffected by `config.cron.userSchedules`.

#### Scenario: Plugin row content and management
- **GIVEN** an admin views the "Plugin Scheduled Messages" subsection
- **WHEN** a plugin-managed row renders
- **THEN** it displays target channel, schedule description (human-readable), the owning plugin name, last run status, and a single Enable/Disable button
- **AND** content management is performed by editing the plugin's config block (`data/config.json`)

### Requirement: Scheduled Message Row Name Prefix

In both Scheduled Messages subsections, when a job has a `name` (for plugin jobs, set by the plugin's `reconcileCronJobs` call), it SHALL be rendered as a bold prefix followed by an em-dash (`*<name>* — `) at the start of the row's text; when the job has no `name` (legacy rows), the prefix SHALL be omitted entirely. The name SHALL pass through the existing Slack mrkdwn-escape helper before being wrapped in `*…*` markers.

#### Scenario: Escaped name keeps the row on one line
- **GIVEN** a job whose user-typed or plugin-typed `name` contains mrkdwn characters
- **WHEN** its row is rendered
- **THEN** the escaped name cannot break row layout
- **AND** the entire row remains on a single line (the prefix replaces no existing fields)

### Requirement: Scheduled Message Edit Modal Name Input

The scheduled-message edit modal (user-created jobs only) SHALL include a required Name input block as the first input above the channel block. The modal-submission handler SHALL trim the submitted name and pass it as the `name` parameter to `createJob` (for new schedules) or `updateJob` (for edits).

#### Scenario: Name input block shape
- **WHEN** the scheduled-message edit modal is rendered
- **THEN** the Name input has `block_id`: `cron_name_block`, `action_id`: `cron_name`, and `type`: `plain_text_input` with `max_length: 80`
- **AND** its label, placeholder, and hint are sourced from the i18n dictionary (`home.scheduled.name_label`, `home.scheduled.name_placeholder`, `home.scheduled.name_hint`)
- **AND** when editing an existing job, `initial_value` SHALL be `job.name` when set (legacy nameless jobs render with no initial value)

#### Scenario: Empty name rejected
- **WHEN** the modal is submitted with an empty (whitespace-only) name
- **THEN** submission is rejected with a block-level validation error
- **AND** the modal re-opens with the error surfaced inline

### Requirement: Home Tab modal payloads are schema-driven

Home Tab modal submissions SHALL validate their `private_metadata` and `view.state.values` reads against zod schemas rather than blind `as` casts (`homeTab.ts`) or manual `typeof` guards (`userSkillsHomeActions.ts` `parseSlugMetadata` / `readInputValue` / `readCheckboxChecked`), preserving each call site's current behavior: a flow that errors on bad metadata today still errors; a helper that returns `null`/`false` on a missing field still returns `null`/`false`.

#### Scenario: Config-file modal metadata is validated

- **WHEN** a Home Tab config-file modal is submitted with `private_metadata` encoding `{ dir, filename }` (or `{ dir }`)
- **THEN** the handler reads the fields via a schema and proceeds exactly as today; a malformed `private_metadata` hits the same error path it does now

#### Scenario: User-skill modal reads degrade gracefully

- **WHEN** `parseSlugMetadata` / `readInputValue` / `readCheckboxChecked` read a modal payload that is missing or wrong-shaped
- **THEN** they return `null`/`false` exactly as today, now via `safeParse` instead of manual guards

### Requirement: Quarantined schedules recovery panel

The Home Tab SHALL present a "Quarantined schedules" section, visible to owner/admin only, when one or more cron jobs are quarantined. Each entry SHALL show a human-readable summary and offer Retry and Delete actions. Both Retry and Delete SHALL be owner/admin-gated (the same gate as the existing worker-quarantine controls). Deletion SHALL be the only path that removes a quarantined job, and it SHALL require an explicit owner/admin action.

#### Scenario: Panel appears only when there is something to recover

- **GIVEN** no cron job is quarantined
- **WHEN** an owner/admin opens the Home Tab
- **THEN** no "Quarantined schedules" section is rendered
- **AND** when at least one job is quarantined, the section is rendered listing each entry with its id/name (when present in the raw object, else a positional index), failing field, and error

#### Scenario: Section is hidden from non-admins

- **GIVEN** one or more cron jobs are quarantined
- **WHEN** a non-admin (member/dev) opens the Home Tab
- **THEN** no "Quarantined schedules" section and no Retry/Delete controls are rendered for them

#### Scenario: Retry re-validates and restores

- **GIVEN** a quarantined job whose raw object has been repaired (or a schema loosened)
- **WHEN** the owner clicks Retry
- **THEN** the stored raw object is re-validated
- **AND** on success it moves from `quarantinedJobs` into the live `jobs` and is persisted and schedulable
- **AND** on failure it remains quarantined and the current error is surfaced

#### Scenario: Delete is explicit and owner/admin-gated

- **GIVEN** a quarantined job the owner/admin has decided to discard
- **WHEN** an owner/admin clicks Delete
- **THEN** the entry is removed from `quarantinedJobs` and the state persisted
- **AND** no non-admin and no automatic process can remove a quarantined job

### Requirement: Frozen-persistence banner

When cron-job persistence is frozen after a total parse failure, the Home Tab SHALL surface a banner to owner/admin indicating that scheduling is paused until `cron-jobs.json` is repaired, so the freeze is never silent beyond the owner DM.

#### Scenario: Banner shown while frozen

- **GIVEN** cron-job persistence is frozen (a total parse failure occurred this process lifetime)
- **WHEN** an owner/admin opens the Home Tab
- **THEN** a banner states that scheduling is paused until `cron-jobs.json` is repaired
- **AND** when persistence is not frozen, no such banner is rendered

### Requirement: Localized Home Tab Strings

All user-visible strings rendered by Home Tab code SHALL be sourced from the localization dictionary via the `t()` helper, not from inline literal strings. Dynamic values that are not natural-language text SHALL pass through verbatim and SHALL NOT be looked up in the dictionary.

#### Scenario: Every kind of user-visible string is localized
- **WHEN** Home Tab code renders section headers, button labels, modal titles and labels, hint text, status indicators, empty-state messages, role badges, or banner text
- **THEN** each is sourced via `t()`

#### Scenario: Non-natural-language values are not looked up
- **WHEN** Home Tab code renders repository names, channel mentions, user mentions, branch names, commit SHAs, file paths, plugin names, or ISO timestamps
- **THEN** each passes through verbatim without a dictionary lookup

#### Scenario: Section headers rendered through t()

- **GIVEN** the configured language is `"fr"`
- **WHEN** any user opens the Home Tab
- **THEN** every section header (e.g. "Status", "Roles", "Repositories", "Settings", "Auto-Respond", "Scheduled Messages", "Plugin Scheduled Messages", "Configuration") is rendered in French
- **AND** the underlying call site uses `t(...)` with a dictionary key, not a literal string

#### Scenario: Button labels rendered through t()

- **GIVEN** the configured language is `"fr"`
- **WHEN** the Home Tab renders buttons (e.g. "Claim Ownership", "Add Admin", "Add Dev", "Transfer Ownership", "Add Rule", "Edit", "Enable", "Disable", "Delete", "Settings", "Save")
- **THEN** the visible button label is the French translation
- **AND** the underlying call site uses `t(...)` with a dictionary key

#### Scenario: Modal labels rendered through t()

- **GIVEN** the configured language is `"fr"`
- **WHEN** a user opens a Home-Tab-launched modal (Add Rule, Edit Rule, Settings, user selectors, scheduled-message edit)
- **THEN** every modal title, input label, hint, option label, and submit-button label is rendered in French via `t()`

#### Scenario: Empty-state and hint text rendered through t()

- **GIVEN** the configured language is `"fr"`
- **WHEN** the Home Tab renders an empty-state message (e.g. "No MCP servers configured", "No rules are configured") or a hint block (e.g. "Manage in data/config.json")
- **THEN** the rendered text is the French translation via `t()`

#### Scenario: Dynamic identifiers pass through unchanged

- **GIVEN** the configured language is `"fr"`
- **WHEN** the Home Tab renders a row that includes a repository name, channel mention `<#C123>`, user mention `<@U456>`, or plugin name
- **THEN** the identifier is rendered verbatim
- **AND** the surrounding natural-language text (e.g. "created by", "last run") is sourced via `t()`

#### Scenario: Snapshot tests run against EN baseline

- **GIVEN** the test suite default language is `"en"`
- **WHEN** existing Home Tab tests run
- **THEN** they pass without modification, producing the same English output as before localization

### Requirement: Schedule Rows Omit Channel Portion When Channelless

The Home Tab Scheduled Messages and Plugin Scheduled Messages subsections SHALL render rows for cron jobs that have no `channel` field, omitting the target-channel portion entirely (no `<#…>` mention, no fallback label, no placeholder text). All other row affordances — Name prefix, schedule description, owner / plugin name, last-run status, Enable/Disable button — SHALL render unchanged.

#### Scenario: Channelless row matches channel-bound rows except for the channel
- **GIVEN** a channelless cron job in either subsection
- **WHEN** its row is rendered
- **THEN** the row looks identical to a channel-bound row in every respect EXCEPT that the channel reference is absent
- **AND** spacing, punctuation, and surrounding separators collapse cleanly (no double separators, no orphaned " — " glue)

#### Scenario: Channelless plugin-managed job omits channel reference

- **GIVEN** a plugin-managed cron job with `pluginManaged === true` and no `channel` field
- **WHEN** an admin opens the Home Tab
- **THEN** the row appears in the "Plugin Scheduled Messages" subsection
- **AND** the row text does NOT contain any `<#…>` channel mention
- **AND** the row text does NOT contain a placeholder/fallback label such as "(channelless)" or "No bound channel"
- **AND** the schedule description, plugin name, last-run status, and Enable/Disable button render exactly as for channel-bound plugin-managed rows

#### Scenario: Channelless row with a name prefix renders cleanly

- **GIVEN** a channelless plugin-managed cron job with `name: "Random Chatter"`
- **WHEN** the Home Tab renders the row
- **THEN** the row's text begins with `*Random Chatter* — ` followed by the rest of the description
- **AND** the channel portion is absent (not replaced by any placeholder)
- **AND** the leading and trailing whitespace/separators around the omitted channel piece collapse cleanly

#### Scenario: Channelless row does NOT show an Edit modal entry point

- **GIVEN** a channelless plugin-managed cron job
- **WHEN** the Home Tab renders the row
- **THEN** the row shows only Enable/Disable (the same restriction that applies to all plugin-managed rows)
- **AND** no Edit / Delete buttons appear

#### Scenario: Channelless row tolerates absent skipDates / skipConditions

- **GIVEN** a channelless plugin-managed cron job with no `skipDates` and no `skipConditions`
- **WHEN** the Home Tab renders the row
- **THEN** the row renders without crashing
- **AND** the existing rules for omitting skip indicators apply unchanged

### Requirement: Viewer-Relative Schedule Timezone Labels

On the Home Tab, the human-readable schedule description for a cron job SHALL omit the timezone abbreviation when the job's effective timezone matches the viewing user's Slack timezone (sourced from the cached Slack user profile, `getUserInfo().tz`), and SHALL show it when they differ. The match SHALL compare the rendered short timezone abbreviation computed at the job's next-run instant in each zone — NOT raw IANA timezone identifiers.

#### Scenario: Abbreviation comes from the locale formatter
- **WHEN** the match is evaluated
- **THEN** each zone's abbreviation is the one produced by the locale formatter (e.g. `"EDT"`, `"UTC"`)
- **AND** two distinct IANA zones that resolve to the same abbreviation at that instant (e.g. `America/New_York` and `America/New_York` → `"EDT"`) are treated as matching and render without a label

#### Scenario: Viewer timezone lookup fails
- **GIVEN** the lookup of the viewer's Slack profile fails
- **WHEN** building the home view scheduled-message rows
- **THEN** the system falls back to always rendering the abbreviation for that viewer
- **AND** no error is raised

#### Scenario: Claude-facing schedule descriptions keep the abbreviation
- **WHEN** a schedule description is returned to Claude or surfaced in a tool-result confirmation (e.g. `create_scheduled_message`)
- **THEN** it always includes the abbreviation (this requirement governs Home Tab display only)

#### Scenario: Job timezone matches the viewer's timezone

- **GIVEN** a viewer whose Slack profile timezone is `America/New_York`
- **AND** a cron job whose timezone is `America/New_York`
- **WHEN** building the home view scheduled-message rows
- **THEN** the schedule description for that job SHALL NOT include a timezone abbreviation (e.g. `"Every day at 11:30 AM"`)

#### Scenario: Equivalent zones collapse to no label

- **GIVEN** a viewer whose Slack profile timezone is `America/New_York`
- **AND** a cron job whose timezone is `America/New_York`
- **AND** both resolve to the same short abbreviation at the job's next-run instant
- **WHEN** building the home view scheduled-message rows
- **THEN** the schedule description SHALL NOT include a timezone abbreviation

#### Scenario: Job timezone differs from the viewer's timezone

- **GIVEN** a viewer whose Slack profile timezone is `America/New_York`
- **AND** a cron job whose timezone is `UTC`
- **WHEN** building the home view scheduled-message rows
- **THEN** the schedule description SHALL include the job's timezone abbreviation (e.g. `"Every day at 3:30 PM UTC"`)

#### Scenario: Plugin-managed rows and detail modal follow the same rule

- **GIVEN** a viewer whose Slack profile timezone differs from a plugin-managed job's timezone
- **WHEN** the plugin-managed subsection rows and the plugin-cron detail modal are rendered
- **THEN** both SHALL include the job's timezone abbreviation
- **AND** when the timezones match, both SHALL omit it

#### Scenario: Viewer has no timezone on their Slack profile

- **GIVEN** a viewer whose Slack profile has no `tz` value
- **WHEN** building the home view scheduled-message rows
- **THEN** every schedule description SHALL include the job's timezone abbreviation (always-show fallback)
- **AND** no error SHALL be raised

### Requirement: Followed Conversations in Auto-Respond Section

The Home Tab auto-respond section (admin-only, unchanged visibility) SHALL render two sub-groups: standing rules (existing rendering, unchanged) and followed conversations (ephemeral rules). Each conversation row SHALL show the channel, current attention level, expiry state, linked-session count, and a "Stop following" button. Ephemeral rows SHALL NOT open the standing-rule edit modal. All new strings SHALL go through `t()` with en/fr parity.

#### Scenario: Conversation row rendering
- **WHEN** an admin opens the Home Tab while an ephemeral rule exists within its window
- **THEN** the auto-respond section shows a followed-conversation row with channel, attention level, time to expiry, session count, and a Stop following button
- **AND** the expiry state reads `expires in Xm`

#### Scenario: Dormant rendering
- **WHEN** an ephemeral rule's `expiresAt` has passed and no message has since arrived in the channel
- **THEN** the row renders the dormant label (such as "dormant — will re-engage if the conversation resumes") instead of a countdown

#### Scenario: Stop following action
- **WHEN** an admin clicks "Stop following" on a conversation row
- **THEN** the ephemeral rule is deleted and the Home Tab re-renders without the row

#### Scenario: No edit modal for ephemeral rules
- **WHEN** an ephemeral rule is rendered
- **THEN** no Edit button (standing-rule modal) is offered for it

### Requirement: Investigations section

The Home Tab SHALL render an admin-gated "Investigations" section only when `config.investigations.enabled` is true. The section SHALL contain: a `conversations_select` channel picker that writes the selected channel to `data/state/investigations.json` with immediate effect (no restart); a list of open investigations, each with a Close button; and a warning line when no channel is configured. All strings SHALL go through `t()`.

#### Scenario: Section visibility

- **WHEN** an admin opens the Home Tab with the feature enabled
- **THEN** the Investigations section renders
- **WHEN** the feature is disabled, or the viewer is below admin
- **THEN** the section is absent

#### Scenario: Open investigation row content

- **WHEN** the section lists an open investigation
- **THEN** the row shows the main-thread permalink, followed-thread count, and starter

#### Scenario: Channel selection is live

- **GIVEN** the picker offers public and private channels, with bot users excluded
- **WHEN** an admin picks a channel in the section
- **THEN** the state file's `channel` is updated
- **AND** the next investigate reaction uses the new channel without a restart

#### Scenario: Closing from the Home Tab

- **WHEN** an admin clicks Close on an open investigation
- **THEN** the investigation is removed from the open index (same path as `close_investigation`)
- **AND** the section re-renders without it

#### Scenario: Unconfigured warning

- **WHEN** the feature is enabled and `channel` is null
- **THEN** the section shows a warning that investigate reactions will escalate to the owner until a channel is picked

### Requirement: Connected Accounts Section
When a connection provider is registered and connections are enabled, the Home Tab SHALL show every user a Connected accounts section listing each provider with the viewing user's status:
- not connected, with Connect;
- active, with the account, granted features, and Edit;
- expired, with Reconnect.

Every action SHALL act only on the acting user's (`body.user.id`) connection. Labels SHALL be localized.

#### Scenario: Unconnected user
- **WHEN** a user with no Google connection opens the Home Tab
- **THEN** Google is listed as not connected with a Connect button

#### Scenario: Disconnect
- **WHEN** a connected user clicks Edit, then Disconnect in the modal, and confirms
- **THEN** their connection is removed and the section shows not connected

#### Scenario: Actions use the clicking user
- **WHEN** users A and B are both connected and B disconnects from the Edit modal
- **THEN** only B's connection is removed and A's stays active

#### Scenario: Provider with no feature
- **WHEN** a provider's plugin registers it without any feature
- **THEN** users without a connection see no row for it (and no section when no other row remains), an active connection keeps Edit (its modal holding only Disconnect), and an expired one shows Edit instead of Reconnect

### Requirement: Connect modal
Connect, Reconnect and Edit SHALL open a modal with one checkbox per enabled feature of that provider (granted ones pre-checked). The ticked boxes SHALL be the connection's new feature set. The modal SHALL update when a box changes: a button that opens a freshly built consent page and a redirected-URL input appear only when a ticked feature isn't granted (or the connection is new or expired), and a Save button without consent appears when the change only removes features.

#### Scenario: Add features on an active connection
- **WHEN** a connected user clicks Edit and ticks a feature they don't have
- **THEN** the modal shows a consent page button built for the ticked features and the redirected-URL input

#### Scenario: Reconnect an expired connection
- **WHEN** a user with an expired Google connection clicks Reconnect
- **THEN** a modal opens with Google's feature checkboxes, a consent page button for that user, and the redirected-URL input

#### Scenario: No change
- **WHEN** a connected user opens Edit and changes nothing
- **THEN** the modal offers no save, only Close and Disconnect

#### Scenario: Consent link expired
- **WHEN** a user pastes a redirect whose consent link expired or was already used
- **THEN** the modal comes back with the error and a consent page button carrying a new link

#### Scenario: Leaving the modal
- **WHEN** a user changes the boxes, or opens the consent page, then closes the modal without saving
- **THEN** their connection is unchanged

### Requirement: Connect modal box changes in order
The connect modal's box changes SHALL be handled one at a time for each user and provider, and each update SHALL replace the modal whatever its current version, so the modal ends on the last change and its consent link.

#### Scenario: Two quick box changes
- **WHEN** a user ticks one feature and then another before the modal has updated for the first
- **THEN** the modal ends up showing both boxes ticked and a consent page button built for both features
- **AND** completing consent through that button stores both features

#### Scenario: No stale link after a quick change
- **WHEN** a user changes the boxes twice in quick succession and then opens the consent page
- **THEN** the consent link the modal shows is the newest one built for that user and provider, and is not refused as an unknown link

#### Scenario: A box change that fails
- **WHEN** building the consent link for a box change fails, or the modal update for it fails
- **THEN** a failed link shows the modal's link-failed note, and a failed update leaves the modal as it was
- **AND** the user's next box change for that provider is still handled

### Requirement: Removing features from the Edit modal
When the ticked set only removes granted features, saving SHALL update the grant's features without consent. While a removal is pending, the modal SHALL note that the provider keeps the permission until the user reconnects, and the saved confirmation SHALL repeat it. An empty selection SHALL offer no save and SHALL point to Disconnect.

#### Scenario: Remove a feature
- **WHEN** a user with Docs and Calendar unticks Calendar and saves
- **THEN** the grant lists only Docs, no consent page is involved, and the confirmation says Google keeps the Calendar permission until they reconnect

#### Scenario: Remove and add at once
- **WHEN** a user unticks one feature and ticks another
- **THEN** the modal shows the removal note and the consent page button, and completing consent stores exactly the ticked features

#### Scenario: Nothing ticked
- **WHEN** a user unticks every feature
- **THEN** the modal offers no save and says to use Disconnect to remove the account

### Requirement: Disconnect in the Edit modal
The Edit modal SHALL hold a Disconnect button styled as dangerous, with a confirmation dialog naming the provider. Confirming SHALL disconnect the acting user's connection (revoking at the provider), replace the modal with a confirmation, and refresh the Home Tab. Dismissing the dialog SHALL change nothing.

#### Scenario: Confirmed disconnect
- **WHEN** a user clicks Disconnect in the Edit modal and confirms
- **THEN** the connection is revoked and deleted, the modal says it is disconnected, and the Home Tab shows not connected

#### Scenario: Dismissed confirmation
- **WHEN** a user clicks Disconnect and dismisses the confirmation
- **THEN** the connection stays active and the modal stays open

### Requirement: Workers Section Groups Lines Into Per-Repo Containers

The Home Tab Workers section SHALL render one full-width collapsible container per repo, in both pool modes. The container title SHALL be the repo name and its subtitle the repo's non-zero counts, each fragment using a Unicode emoji, never a `:shortcode:`, so the subtitle stays within 150 characters. Each worker, queued request or active change SHALL be one child of its repo's container.

#### Scenario: Reusable pool with two repos

- **GIVEN** the reusable pool has workers in repos `api` and `web`
- **WHEN** a dev opens the Home Tab
- **THEN** the Workers section shows one container titled `api` and one titled `web`
- **AND** each container's children are that repo's worker lines followed by its queued requests
- **AND** the section header and the active tester-runs line stay above the containers

#### Scenario: Disposable mode groups active changes by repo

- **GIVEN** the reusable pool is disabled and there are active changes in repos `api` and `web`
- **WHEN** a dev opens the Home Tab
- **THEN** each repo's active changes render as the children of a container titled with that repo
- **AND** the subtitle shows the repo's non-zero active and failed change counts

#### Scenario: Subtitle lists only non-zero counts

- **GIVEN** repo `web` has 1 idle worker and nothing else
- **WHEN** the Home Tab renders
- **THEN** the `web` container subtitle shows the idle count only, never zero counts

#### Scenario: Every count non-zero stays within the limit

- **GIVEN** repo `api` has three-digit idle, busy, initializing, quarantined, failed and queued counts
- **WHEN** the Home Tab renders in English or French
- **THEN** the `api` subtitle shows all six counts and is at most 150 characters

#### Scenario: No workers

- **GIVEN** there are no workers and no active changes
- **WHEN** the Home Tab renders
- **THEN** the Workers section shows its existing empty-state text and no container

### Requirement: Workers Containers Expand When Attention Is Needed

A repo's Workers container SHALL render expanded when the repo has a quarantined or failed worker, or a failed active change in disposable mode, and collapsed otherwise. The quarantined worker's "Discard & restore" button SHALL stay available inside the container, admin-gated as before.

#### Scenario: Quarantined worker expands its repo

- **GIVEN** repo `api` has a quarantined worker and repo `web` has only idle workers
- **WHEN** an admin opens the Home Tab
- **THEN** the `api` container is expanded and shows the "Discard & restore" button next to the quarantined worker
- **AND** the `web` container is collapsed

#### Scenario: Failed worker expands its repo

- **GIVEN** repo `api` has a failed worker and no quarantined worker
- **WHEN** the Home Tab renders
- **THEN** the `api` container is expanded and shows no "Discard & restore" button

#### Scenario: Failed active change expands its repo in disposable mode

- **GIVEN** the reusable pool is disabled and repo `api` has a failed active change
- **WHEN** the Home Tab renders
- **THEN** the `api` container is expanded

#### Scenario: Busy workers alone stay collapsed

- **GIVEN** repo `api` has busy and idle workers only
- **WHEN** the Home Tab renders
- **THEN** the `api` container is collapsed and its subtitle shows the busy and idle counts

### Requirement: Workers Container Overflow Opens A Modal

When a repo has more than 10 lines, its container SHALL show 9 lines, quarantined and failed lines first, then a final child with the hidden-line count and a "View all" button. The button SHALL open a modal listing the repo's lines from the live state at click time, up to Slack's 100-block modal limit, with the same per-line buttons as the container.

#### Scenario: Repo with 14 lines

- **GIVEN** repo `api` has 10 workers and 4 queued requests
- **WHEN** the Home Tab renders
- **THEN** the `api` container holds 10 children: 9 lines and a final child saying 5 more with a "View all" button

#### Scenario: Urgent lines are shown first

- **GIVEN** repo `api` overflows and has a quarantined worker
- **WHEN** the Home Tab renders
- **THEN** the quarantined worker's line, with its "Discard & restore" button, is among the 9 visible lines

#### Scenario: More urgent lines than visible slots

- **GIVEN** repo `api` has 11 quarantined workers
- **WHEN** the Home Tab renders
- **THEN** the container shows 9 quarantined lines and a final child saying 2 more with a "View all" button
- **AND** the modal lists all 11, each with its "Discard & restore" button

#### Scenario: View all opens the full list

- **WHEN** a dev clicks "View all" on the `api` container
- **THEN** a modal opens listing every worker, queued request or active change for `api`, read from the state at click time
- **AND** the modal's title, button and count text are localized through `t()`

#### Scenario: Modal stops at the block limit

- **GIVEN** repo `api` has more lines than fit in a 100-block modal
- **WHEN** a dev clicks "View all"
- **THEN** the modal shows as many lines as fit and ends with a localized line saying how many more are not shown

#### Scenario: View all refuses a viewer below dev

- **GIVEN** a user whose role is below dev, for instance one downgraded after the Home Tab rendered
- **WHEN** they click "View all"
- **THEN** the click is refused and no modal opens

### Requirement: Connect modal completes without a paste
For a provider that uses the relay, the connect modal SHALL say the connection finishes on its own after consent and SHALL keep the redirected-URL input as a fallback. When Clack claims the result, it SHALL update the modal if it is still open (the saved confirmation, or the error with a fresh consent button) and SHALL refresh the user's Home Tab either way.

#### Scenario: Modal open at completion
- **WHEN** a user opens the consent page from the modal, consents, and returns to Slack with the modal still open
- **THEN** the modal shows the saved confirmation without a paste and the Home Tab shows the account

#### Scenario: Return through the relay page
- **WHEN** the relay page sends the user back to Slack after consent
- **THEN** Slack opens on Clack's App Home, where the modal or the Home Tab already shows the result

#### Scenario: Modal closed before completion
- **WHEN** a user closes the modal after opening the consent page, then consents
- **THEN** the connection completes and the Home Tab shows the account

#### Scenario: Claimed error with the modal open
- **WHEN** the claimed result is an error or the code exchange fails
- **THEN** the modal shows the localized error and a consent page button carrying a new link

#### Scenario: Loopback provider
- **WHEN** a user opens the connect modal for a provider that does not use the relay
- **THEN** the modal asks for the redirected URL to be pasted, as without a relay

### Requirement: Open code channels section

When code channels are enabled and at least one is open, the Home Tab SHALL show devs and above an "Open code channels" section. It SHALL list each open channel the viewer may see, newest first, as a channel link with its repo, branch and PR link. A private channel SHALL be listed only to its requester, and to admins when no person requested it. The list SHALL fit in one block, naming how many more are open past its cap.

#### Scenario: Dev with open channels

- **WHEN** a dev opens the Home Tab while two public code channels are open
- **THEN** the section lists both, each with its channel link, repo, branch and PR link when it has one

#### Scenario: Private channel of another user

- **WHEN** a dev opens the Home Tab while a private code channel someone else requested is open
- **THEN** that channel is not listed

#### Scenario: Private channel no person requested

- **WHEN** an admin opens the Home Tab while a private code channel opened by a plugin, or recorded without its requester, is open
- **THEN** that channel is listed
- **AND** a dev who is not an admin does not see it

#### Scenario: Member or nothing open

- **WHEN** a member opens the Home Tab, or no code channel is open, or code channels are disabled
- **THEN** the section is not shown

#### Scenario: More channels than the cap

- **WHEN** more open channels are visible than the list holds
- **THEN** the list shows the newest ones and says how many more are open

### Requirement: Workers section shows queued tester runs

The Home Tab Workers section SHALL show tester runs waiting for a slot next to the active tester-runs line, above the per-repo containers: their count and, for each, its repository, branch and queue position. With nothing active or queued, no tester line SHALL show.

#### Scenario: Run active and runs queued

- **GIVEN** one tester run holds the only slot and two tester runs are queued
- **WHEN** an admin opens the Home Tab
- **THEN** the tester line shows the active run, then the two queued runs with their repository, branch and position

#### Scenario: Nothing active or queued

- **WHEN** no tester run is active or queued
- **THEN** the Workers section shows no tester line
