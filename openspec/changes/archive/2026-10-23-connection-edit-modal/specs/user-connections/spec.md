## ADDED Requirements

### Requirement: Editing a connection's features
A connection's features SHALL be the set the user last saved. Completing consent SHALL store exactly the selected features whose scopes the provider granted, replacing the stored refresh token with the new one. Saving a selection that only removes features SHALL update the grant's `features` without consent, keep its `scopes` and refresh token, and drop cached access tokens.

#### Scenario: Add a feature
- **WHEN** a user with an active grant for one feature selects both features and completes consent
- **THEN** the grant lists both features and the union of their scopes

#### Scenario: Replace a feature
- **WHEN** a user with feature A selects only feature B and completes consent
- **THEN** the grant lists only feature B

#### Scenario: Remove a feature without consent
- **WHEN** a user with features A and B saves a selection of only A
- **THEN** the grant lists only A, its scopes and refresh token are unchanged, and no request is sent to the provider

#### Scenario: Removal on a connection that is no longer active
- **WHEN** a removal is saved but the grant has meanwhile expired or been disconnected
- **THEN** nothing is written and the user is told to reconnect

## REMOVED Requirements

### Requirement: Adding features to an existing connection
**Reason**: Replaced by "Editing a connection's features": the selection is the exact feature set, not a union with the granted features, and removals need no consent.
**Migration**: None; existing grants keep their features until the user edits them.
