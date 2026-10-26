# connection-permissions Specification

## Purpose
Lets admins and plugins restrict where and for whom a connection feature may be used: a built-in Where permission per feature, plugin-declared permissions with core- or plugin-evaluated types, plugin defaults, admin-set values from the Home Tab, and evaluation against each turn's facts.

## Requirements

### Requirement: Built-in Where permission
Every registered connection feature SHALL have a Where permission whose value is `dm` (DMs with Clack only), `private` (DMs and group DMs) or `anywhere`. Its default SHALL be the feature's declared `defaultWhere`, or `anywhere` when the feature declares none.

#### Scenario: Feature without a declared default
- **WHEN** a plugin registers a feature without `defaultWhere` and no admin has set its Where value
- **THEN** the feature's Where permission allows DMs, group DMs and channels

#### Scenario: Plugin default
- **WHEN** a plugin registers `calendar-edit` with `defaultWhere: "dm"` and no admin has set its Where value
- **THEN** the feature's Where permission allows only DMs with Clack

### Requirement: Plugin-declared permissions
`sdk.registerConnectionPermission(spec)` SHALL register a permission identified as `<plugin>:<key>`, with a label, a non-empty list of the calling plugin's feature keys it applies to, a type, and a default valid for that type. A spec naming a feature the plugin has not registered, a duplicate key, or an invalid default SHALL be refused and logged.

#### Scenario: Permission over two features
- **WHEN** a plugin registers a `role` permission applying to `calendar` and `calendar-edit`
- **THEN** one value governs both features

#### Scenario: Unknown feature
- **WHEN** a plugin registers a permission applying to a feature key it has not registered
- **THEN** the registration is refused and logged

#### Scenario: Duplicate key
- **WHEN** a plugin registers a second permission with a key it already registered
- **THEN** the second registration is refused and logged

#### Scenario: Default outside the type
- **WHEN** a plugin registers a `select` permission whose default is not one of its options
- **THEN** the registration is refused and logged

#### Scenario: No features listed
- **WHEN** a plugin registers a permission with an empty feature list
- **THEN** the registration is refused

#### Scenario: Plugin reload
- **WHEN** a plugin reloads and registers a different permission set
- **THEN** only the new set is registered for that plugin, and stored values of permissions it no longer registers are kept

### Requirement: Core-evaluated permission types
Core SHALL evaluate three types: `conversation` (`dm`, `private` or `anywhere`, as the Where permission; a turn whose conversation kind is `none` is never allowed), `role` (allowed when the requester's role meets the minimum role), and `channels` (a list of channel ids; a channel turn is allowed only in a listed channel, while DMs and group DMs are not affected).

#### Scenario: Role below the minimum
- **WHEN** a `role` permission set to `dev` applies to a feature and a member addresses Clack
- **THEN** the permission denies the turn

#### Scenario: Channel not in the list
- **WHEN** a `channels` permission lists only one channel and a user addresses Clack in another channel's thread
- **THEN** the permission denies the turn

#### Scenario: Turn without a conversation
- **WHEN** a `conversation` permission set to `anywhere` is evaluated for a turn whose conversation kind is `none`
- **THEN** the permission denies the turn

#### Scenario: DM under a channels permission
- **WHEN** the same user addresses Clack in a DM
- **THEN** the `channels` permission allows the turn

### Requirement: Plugin-evaluated permission types
A `boolean` or `select` permission (with plugin-defined options, each a value and a label) SHALL declare a synchronous evaluator, called with the stored value and the turn's facts: requester id, role, conversation kind, channel id and whether the turn is addressed. It returns allowed, or denied with an optional reason. An evaluator that throws or returns anything else SHALL deny and log.

#### Scenario: Evaluator denies with a reason
- **WHEN** a plugin's `select` evaluator returns denied with reason "only for your own organization"
- **THEN** the feature is not usable for the turn and the reason reaches Claude

#### Scenario: Evaluator throws
- **WHEN** an evaluator throws during a turn
- **THEN** the permission denies the turn and the error is logged

#### Scenario: Spec without an evaluator
- **WHEN** a plugin registers a `select` permission without an evaluator
- **THEN** the registration is refused

### Requirement: Effective permission values
A permission's effective value SHALL be the value an admin stored for it, or its default when none is stored. A stored value that does not fit the permission's type SHALL be ignored with a logged warning, and the default SHALL apply, without deleting the stored entry.

#### Scenario: No stored value
- **WHEN** no admin ever set a permission
- **THEN** its default applies, and a later change of the plugin's default takes effect

#### Scenario: Stored value no longer valid
- **WHEN** a stored `select` value names an option the plugin no longer declares
- **THEN** the default applies and a warning is logged

### Requirement: Admin Manage permissions modal
In the Home Tab's Connected accounts section, an admin or owner SHALL see a Manage permissions button for each provider that has features. Its modal lists each feature with its Where permission and every permission applying to it, each preset to its stored value or a "use default" choice naming the default.

#### Scenario: Member views the Home Tab
- **WHEN** a member or dev opens the Home Tab
- **THEN** no Manage permissions button is shown

#### Scenario: Admin opens the modal
- **WHEN** an admin clicks Manage permissions for Google
- **THEN** the modal lists every registered Google feature (Docs, Calendar, Calendar edit, Gmail) with their Where values and every plugin permission applying to them

### Requirement: Saving permission values
Submitting the modal SHALL re-check that the submitter is admin or owner, validate each value against its permission's type, store chosen values with the submitter and time, and remove the stored value of every permission set to "use default". A saved value SHALL apply from the next turn, with no restart.

#### Scenario: Non-admin submission
- **WHEN** a submission arrives from a user who is no longer an admin
- **THEN** nothing is stored and the modal shows an error

#### Scenario: Invalid value submitted
- **WHEN** a submission chooses a `select` option the plugin no longer declares
- **THEN** the modal shows an error on that permission and nothing from the submission is stored

#### Scenario: Value takes effect
- **WHEN** an admin sets Calendar edit's Where to `dm` and a user then mentions Clack in a channel
- **THEN** that turn cannot use Calendar edit

#### Scenario: Back to the default
- **WHEN** an admin sets a permission to "use default"
- **THEN** its stored value is removed and the plugin's default applies

### Requirement: Permission values persisted
Permission values SHALL be stored in a state file read through a permissive schema: an unreadable file or entry SHALL be logged and treated as unset, never deleted. Each entry SHALL carry the value, who set it and when, and MAY carry per-tool overrides, which this version reads and keeps but does not apply.

#### Scenario: Corrupt state file
- **WHEN** the permissions file is not valid JSON
- **THEN** every permission uses its default, a warning is logged, and the file is left in place

#### Scenario: Entry with tool overrides
- **WHEN** a stored entry carries tool overrides
- **THEN** the entry is read, its feature-level value applies, and the overrides are kept on the next save
