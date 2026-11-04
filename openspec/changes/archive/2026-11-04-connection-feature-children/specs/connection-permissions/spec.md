## ADDED Requirements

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
