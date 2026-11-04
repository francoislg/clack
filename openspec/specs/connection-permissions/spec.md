# connection-permissions Specification

## Purpose
Lets admins and plugins restrict where and for whom a connection feature may be used: a built-in Where permission per feature, plugin-declared permissions with core- or plugin-evaluated types, plugin defaults, admin-set values from the Home Tab, and evaluation against each turn's facts.

## Requirements

### Requirement: Built-in Where permission
Every registered connection feature SHALL have a Where permission whose value is a set of places drawn from `dm` (DMs with Clack), `group` (group DMs), `channel` (channels and their threads) and `scheduled` (scheduled jobs). `dm` SHALL always be in the set. Its default SHALL be the feature's declared default Where list, or `dm`, `group` and `channel`. A turn SHALL be allowed when its conversation kind is in the set; a turn of kind `none` is not, except a scheduled run.

#### Scenario: Scheduled run
- **WHEN** a scheduled run uses a feature
- **THEN** it is evaluated against the `scheduled` place instead of its conversation kind (see "Scheduled runs use the creator's grant")

#### Scenario: Feature without a declared default
- **WHEN** a plugin registers a feature without a default Where list and no admin has set its Where value
- **THEN** the feature's Where permission allows DMs, group DMs and channels, and not scheduled jobs

#### Scenario: Plugin default
- **WHEN** a plugin registers `calendar-edit` with default Where `["dm"]` and no admin has set its Where value
- **THEN** the feature's Where permission allows only DMs with Clack

#### Scenario: Channels without group DMs
- **WHEN** a feature's Where value is `dm` and `channel`
- **THEN** a user mentioning Clack in a channel thread can use the feature, and a user addressing Clack in a group DM cannot

#### Scenario: DMs cannot be removed
- **WHEN** a stored or declared Where value omits `dm`
- **THEN** `dm` is still allowed

#### Scenario: Old string value
- **WHEN** the stored Where value is a single string such as `"private"`
- **THEN** it does not fit the type, a warning is logged, and the feature's default applies

### Requirement: Effective permission values
A permission's effective value SHALL be the value an admin stored for it, or its default when none is stored. A stored value that does not fit the permission's type SHALL be ignored with a logged warning, and the default SHALL apply, without deleting the stored entry.

#### Scenario: No stored value
- **WHEN** no admin ever set a permission
- **THEN** its default applies, and a later change of the plugin's default takes effect

#### Scenario: Stored value no longer valid
- **WHEN** a stored Minimum role value names a role that does not exist
- **THEN** the default applies and a warning is logged

### Requirement: Admin Manage permissions modal
In the Home Tab's Connected accounts section, an admin or owner SHALL see a Manage permissions button for each provider that has features. Its modal SHALL list every feature of the provider. For the feature that is shown (see "One feature shown at a time"), it SHALL show the Where permission (DMs shown as always allowed, and checkboxes for Group DMs, Channels and Scheduled jobs) and the Minimum role, each preset to its stored value, or to "use default" naming the default.

#### Scenario: Member views the Home Tab
- **WHEN** a member or dev opens the Home Tab
- **THEN** no Manage permissions button is shown

#### Scenario: Admin opens the modal
- **WHEN** an admin clicks Manage permissions for Google
- **THEN** the modal lists every registered Google feature (Docs, Calendar, Calendar edit, Gmail), each with a Show / Hide button, and shows the Where checkboxes and Minimum role of at most one of them

#### Scenario: Custom Where with no box ticked
- **WHEN** an admin chooses a custom Where value for a feature and ticks none of its checkboxes
- **THEN** the stored value is DMs only

### Requirement: Saving permission values
Submitting the modal SHALL re-check that the submitter is admin or owner, validate each value against its permission's type, store chosen values with the submitter and time, and remove the stored value of every permission set to "use default". A saved value SHALL apply from the next turn, with no restart.

#### Scenario: Non-admin submission
- **WHEN** a submission arrives from a user who is no longer an admin
- **THEN** nothing is stored and the modal shows an error

#### Scenario: Invalid value submitted
- **WHEN** a submission carries a Minimum role that is not a Clack role
- **THEN** the modal shows an error on that permission and nothing from the submission is stored

#### Scenario: Invalid value in a hidden feature
- **WHEN** a submission carries an invalid pending value for a feature that is not shown
- **THEN** the modal shows the error on its first input, naming that feature, and nothing from the submission is stored

#### Scenario: Value takes effect
- **WHEN** an admin sets Calendar edit's Where to DMs only and a user then mentions Clack in a channel
- **THEN** that turn cannot use Calendar edit

#### Scenario: Back to the default
- **WHEN** an admin sets a permission to "use default"
- **THEN** its stored value is removed and the plugin's default applies

#### Scenario: Edit made in a feature that is now hidden
- **WHEN** an admin changes Calendar edit's Minimum role, shows Gmail instead, and saves
- **THEN** Calendar edit's new Minimum role is stored

#### Scenario: Feature never shown
- **WHEN** an admin saves without ever showing Docs, whose Where has a stored value
- **THEN** Docs' stored values are unchanged

### Requirement: One feature shown at a time
The Manage permissions modal SHALL show the inputs of at most one feature; every other feature SHALL show a one-line summary of its current values. A feature with any stored value SHALL be marked as customized in its header. The modal SHALL open with no feature shown. Showing a feature SHALL hide the open one, and a feature shown again SHALL carry its earlier edits.

#### Scenario: Opens with every feature hidden
- **WHEN** an admin opens the modal and only Calendar edit has stored values
- **THEN** no feature's inputs are shown, Calendar edit is marked as customized, and every feature shows a summary such as "Where: DMs (default) · Minimum role: Everyone (default)"

#### Scenario: Switching features
- **WHEN** Calendar edit is shown and the admin clicks Show on Gmail
- **THEN** Gmail's inputs are shown and Calendar edit shows its summary

#### Scenario: Hiding the shown feature
- **WHEN** Calendar edit is shown and the admin clicks Hide on it
- **THEN** no feature's inputs are shown and Calendar edit shows its summary

#### Scenario: Edits survive hiding
- **WHEN** an admin picks Custom with Channels ticked on Docs, shows Gmail, then shows Docs again
- **THEN** Docs' inputs show Custom with Channels ticked, and its summary shows that value while hidden

### Requirement: Permission values persisted
Permission values SHALL be stored in a state file read through a permissive schema: an unreadable file or entry SHALL be logged and treated as unset, never deleted. Each entry SHALL carry the value, who set it and when, and MAY carry per-tool overrides, which this version reads and keeps but does not apply.

#### Scenario: Corrupt state file
- **WHEN** the permissions file is not valid JSON
- **THEN** every permission uses its default, a warning is logged, and the file is left in place

#### Scenario: Entry with tool overrides
- **WHEN** a stored entry carries tool overrides
- **THEN** the entry is read, its feature-level value applies, and the overrides are kept on the next save

### Requirement: Core permission catalog
Connection permissions SHALL be a fixed core catalog applied to every registered feature: Where (see "Built-in Where permission") and Minimum role. Plugins SHALL NOT register permissions of their own; they set only each feature's defaults. A feature's turn SHALL be allowed only when every catalog permission allows it.

#### Scenario: Every feature has both permissions
- **WHEN** a plugin registers a feature with no defaults
- **THEN** the feature has a Where permission and a Minimum role permission, with their built-in defaults

#### Scenario: No plugin permission API
- **WHEN** a plugin looks for a member that registers its own permission
- **THEN** the SDK has none

### Requirement: Minimum role permission
Every registered feature SHALL have a Minimum role permission whose value is a Clack role (`member`, `dev`, `admin`, `owner`). It SHALL allow a turn only when the role of the user whose grant the turn would use meets it: the requester in a conversational turn, the job's creator in a scheduled run. Its default SHALL be the feature's declared default minimum role, or `member`.

#### Scenario: Role below the minimum
- **WHEN** a feature's Minimum role is `dev` and a member with a usable grant addresses Clack
- **THEN** the feature is not usable for the turn, and its stub says it needs a higher role

#### Scenario: Scheduled run of a member's job
- **WHEN** a feature's Minimum role is `dev`, its Where includes Scheduled jobs, and a job created by a member fires
- **THEN** the run cannot use the feature

#### Scenario: Default minimum role
- **WHEN** a plugin registers a feature without a default minimum role and no admin has set one
- **THEN** every role can use the feature, subject to the other permission

### Requirement: Child permissions
Each discovered child of a feature SHALL have a Where permission and a Minimum role permission of the same types as its feature's. A child permission with no stored value SHALL take its feature's effective value ("Same as parent"); a stored child value SHALL replace the feature's value for that child. Plugins SHALL NOT set child defaults.

#### Scenario: Child left as Same as parent
- **WHEN** the feature's Where is DMs and channels and no admin set the `users` child's Where
- **THEN** `users` is usable in DMs and channels, and not in scheduled jobs

#### Scenario: Child overrides the parent
- **WHEN** the feature's Where omits Scheduled jobs and the `accounts` child's stored Where includes them
- **THEN** a scheduled run can use `accounts`

#### Scenario: Parent changed later
- **WHEN** an admin changes the feature's Minimum role to `dev` and the `health` child has no stored value
- **THEN** `health` requires `dev` from the next turn

#### Scenario: Invalid stored child value
- **WHEN** a child's stored Minimum role names a role that does not exist
- **THEN** a warning is logged and the child takes its feature's effective value

### Requirement: Child sections in the Manage permissions modal
For a feature with children, the Manage permissions modal SHALL list each child under its feature, with its own Show / Hide button. A shown child SHALL offer "Same as <feature>" or custom values for Where and Minimum role; a hidden child SHALL show a one-line summary and is marked as customized when it has a stored value. Only one feature or child SHALL be shown at a time. Children past the modal's block budget SHALL be summarized in one context line.

#### Scenario: Admin opens the modal
- **WHEN** an admin opens Manage permissions for a provider whose feature has children `accounts` and `users`
- **THEN** the feature is listed with `accounts` and `users` under it, every one hidden, and each child's summary reads "Same as <feature>" when it has no stored value

#### Scenario: Back to Same as parent
- **WHEN** an admin sets a child's Where to "Same as <feature>" and saves
- **THEN** the child's stored Where value is removed and it takes the feature's value

#### Scenario: Removed child
- **WHEN** a child with stored values is no longer discovered
- **THEN** the modal does not list it and its stored values are unchanged

#### Scenario: More children than the block budget
- **WHEN** a feature has more children than the modal's remaining block budget
- **THEN** the children within the budget render as sections and the rest are named in one context line
