# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: One feature shown at a time
The Manage permissions modal SHALL show the inputs of at most one feature; every other feature SHALL show a one-line summary of its current values. A feature with any stored value SHALL be marked as customized in its header. The modal SHALL open on the first customized feature, or with none shown. Showing a feature SHALL hide the open one, and a feature shown again SHALL carry its earlier edits.

#### Scenario: Opens on the customized feature
- **WHEN** an admin opens the modal and only Calendar edit has stored values
- **THEN** Calendar edit's inputs are shown, marked as customized, and Docs, Calendar and Gmail show summaries such as "Where: DMs (default) · Minimum role: Everyone (default)"

#### Scenario: Nothing customized
- **WHEN** an admin opens the modal and no Google permission has a stored value
- **THEN** every feature shows its summary and none of their inputs

#### Scenario: Switching features
- **WHEN** Calendar edit is shown and the admin clicks Show on Gmail
- **THEN** Gmail's inputs are shown and Calendar edit shows its summary

#### Scenario: Hiding the shown feature
- **WHEN** Calendar edit is shown and the admin clicks Hide on it
- **THEN** no feature's inputs are shown and Calendar edit shows its summary

#### Scenario: Edits survive hiding
- **WHEN** an admin picks Custom with Channels ticked on Docs, shows Gmail, then shows Docs again
- **THEN** Docs' inputs show Custom with Channels ticked, and its summary shows that value while hidden
