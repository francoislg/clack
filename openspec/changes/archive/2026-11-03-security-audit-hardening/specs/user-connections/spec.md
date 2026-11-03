## MODIFIED Requirements

### Requirement: Connections require the secrets key

Connections SHALL be enabled only when a valid 32-byte base64 key is available, read from the file named by `CLACK_SECRETS_KEY_FILE` when set, otherwise from `CLACK_SECRETS_KEY`. Otherwise every connection surface (Home Tab section, gated tools, stubs) SHALL stay inert, an error SHALL be logged, and the owner SHALL be DMed once per boot naming the variables.

#### Scenario: Key missing

- **WHEN** a plugin registers a provider and neither `CLACK_SECRETS_KEY_FILE` nor `CLACK_SECRETS_KEY` yields a valid key
- **THEN** no Connected accounts section appears and the owner receives one DM

#### Scenario: Key from a file

- **WHEN** `CLACK_SECRETS_KEY_FILE` names a readable file holding a valid key and `CLACK_SECRETS_KEY` is unset
- **THEN** connections are enabled with that key

#### Scenario: Key file unreadable

- **WHEN** `CLACK_SECRETS_KEY_FILE` names a file that is missing or holds an invalid key
- **THEN** connections stay inert even if `CLACK_SECRETS_KEY` is set, and the DM names the file variable

## ADDED Requirements

### Requirement: Refresh writes only to the grant it read

A token refresh SHALL store its rotated refresh token and cache its access token only when the connection still holds the same grant it read when the refresh started (same account and creation time). Otherwise the refresh result SHALL be discarded.

#### Scenario: Reconnect during a refresh

- **WHEN** a refresh is in flight and the user disconnects and connects another account before it completes
- **THEN** the new grant keeps its own refresh token and no access token from the old account is cached for it

#### Scenario: Disconnect during a refresh

- **WHEN** a refresh is in flight and the user disconnects before it completes
- **THEN** no access token or rotated refresh token is kept in memory for that connection

### Requirement: Consent completion is strict

Completing a connection SHALL accept only a pasted URL on the provider's loopback redirect origin, SHALL check that the `state` belongs to the user before consuming it, and SHALL keep the stored refresh token's account when the provider returns no new refresh token. A failed new consent link SHALL not supersede the user's earlier link. The modal SHALL not show a pasted URL again after a failed paste.

#### Scenario: Pasted URL from another site

- **WHEN** a user pastes `https://evil.example/cb?code=…&state=…`
- **THEN** the paste is refused and no code exchange happens

#### Scenario: Another user's redirect

- **WHEN** user B pastes a redirect URL carrying user A's `state`
- **THEN** B's paste is refused and A's link still completes

#### Scenario: No refresh token in the response

- **WHEN** a reconnect returns an id token for account Y and no refresh token while the stored secret belongs to account X
- **THEN** the connection is refused and the stored grant is unchanged

#### Scenario: Failed paste

- **WHEN** a paste fails and the modal is shown again
- **THEN** the URL field is empty

### Requirement: Account checks on every refresh

Every refresh SHALL re-apply the provider's declared account checks to the id-token claims it returns, using the plugin's current declaration. A failed check SHALL mark the connection `expired`.

#### Scenario: Workspace domain changed

- **WHEN** the Google plugin's `workspaceDomain` changes and a user connected under the old domain needs a fresh access token
- **THEN** the refresh fails the account check and the connection becomes `expired`

#### Scenario: Refresh without an id token

- **WHEN** a provider declares account checks and a refresh response carries no id token
- **THEN** the access token is used and the checks from the last id token that carried them still stand

### Requirement: Id token claims are checked

Before applying account checks, core SHALL require the id token's `iss` to be one of the provider's declared issuers, its `aud` to equal the plugin's client id, and its `exp` to be in the future. A token failing any of these SHALL be treated as a failed account check.

#### Scenario: Wrong audience

- **WHEN** the token endpoint returns an id token whose `aud` is another client id
- **THEN** the connection is refused, the obtained token is revoked, and the user sees a localized error

### Requirement: Disconnect removes private conversation transcripts

Disconnecting, and a roster purge, SHALL delete the Agent SDK transcript files of every private conversation the user owns and remove those conversations from their sessions, so the user's next addressed turn starts a new private conversation.

#### Scenario: User disconnects after reading Docs

- **WHEN** a user who read Docs in two threads disconnects Google
- **THEN** the SDK transcripts of their two private conversations no longer exist on disk
- **AND** both sessions hold no private conversation for that user
