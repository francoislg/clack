## REMOVED Requirements

### Requirement: Contexts accept only DM in this version
**Reason**: Where a connection may be used no longer depends on the conversation kind; it depends on whether the turn's requester addressed Clack (see plugin-connections).
**Migration**: Existing grants stored with `contexts: ["dm"]` stay readable and work in every conversation; the field is ignored.

## MODIFIED Requirements

### Requirement: Encrypted connection store
Connections SHALL be stored in `connections.json` in the credentials directory's `secrets/` folder (file `0600`, directory `0700`), keyed by `(userId, provider)`. Each entry SHALL hold the account identifier, granted scopes, granted features (`<plugin>:<feature>`), status (`active` or `expired`), timestamps, and the refresh token encrypted with AES-256-GCM under `CLACK_SECRETS_KEY` with `userId|provider` as additional authenticated data. Access tokens SHALL never be persisted.

#### Scenario: Ciphertext moved between users
- **WHEN** user A's encrypted secret is placed in user B's entry
- **THEN** decryption fails and B's connection is treated as expired

#### Scenario: Stored entry holds no access token
- **WHEN** a connection is created or refreshed
- **THEN** `connections.json` contains the encrypted refresh token and no access token

## ADDED Requirements

### Requirement: Grants carry no usage contexts
A new grant SHALL be stored without a `contexts` field. The store SHALL still read a grant that carries `contexts` with any array of strings, and SHALL ignore it when deciding whether the grant is usable.

#### Scenario: Stored grant
- **WHEN** a user completes a connection
- **THEN** the stored grant has no `contexts` field

#### Scenario: Existing DM-only grant
- **WHEN** a grant stored with `contexts: ["dm"]` belongs to a user who mentions Clack in a channel
- **THEN** the grant is usable for that turn

#### Scenario: Unknown context value
- **WHEN** a stored grant carries `contexts: ["dm", "channel"]`
- **THEN** the store reads the grant without logging a mismatch
