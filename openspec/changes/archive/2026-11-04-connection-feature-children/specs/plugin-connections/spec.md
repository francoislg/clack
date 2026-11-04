## ADDED Requirements

### Requirement: Children are not Connect choices
A feature's children SHALL have no scopes of their own. The Connect and Edit feature checkboxes SHALL list the feature once, never its children, and a grant that makes the feature usable SHALL make each of its children usable subject only to their permissions.

#### Scenario: Connect modal
- **WHEN** a user opens Connect for a provider whose feature has children `accounts` and `users`
- **THEN** the modal offers one checkbox for the feature and none for `accounts` or `users`

#### Scenario: Feature unticked
- **WHEN** a user edits their grant and unticks the feature
- **THEN** none of its children is usable in their turns
