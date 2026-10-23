# user-connections Specification

## Purpose
Per-user connections to external services: one generic OAuth authorization-code flow with PKCE run by core from a plugin's provider declaration, an encrypted store of refresh tokens in the credentials directory, token refresh and expiry, disconnect and purge, and grants that record the approved features a requester can use in any turn addressed to Clack.

## Requirements

### Requirement: Connections require the secrets key
Connections SHALL be enabled only when `CLACK_SECRETS_KEY` holds a valid 32-byte base64 value. Otherwise every connection surface (Home Tab section, gated tools, stubs) SHALL stay inert, an error SHALL be logged, and the owner SHALL be DMed once per boot naming the variable.

#### Scenario: Key missing
- **WHEN** a plugin registers a provider and `CLACK_SECRETS_KEY` is unset
- **THEN** no Connected accounts section appears and the owner receives one DM

### Requirement: Encrypted connection store
Connections SHALL be stored in `connections.json` in the credentials directory's `secrets/` folder (file `0600`, directory `0700`), keyed by `(userId, provider)`. Each entry SHALL hold the account identifier, granted scopes, granted features (`<plugin>:<feature>`), status (`active` or `expired`), timestamps, and the refresh token encrypted with AES-256-GCM under `CLACK_SECRETS_KEY` with `userId|provider` as additional authenticated data. Access tokens SHALL never be persisted.

#### Scenario: Ciphertext moved between users
- **WHEN** user A's encrypted secret is placed in user B's entry
- **THEN** decryption fails and B's connection is treated as expired

#### Scenario: Stored entry holds no access token
- **WHEN** a connection is created or refreshed
- **THEN** `connections.json` contains the encrypted refresh token and no access token

### Requirement: Store reads and writes
The store SHALL be read through a permissive zod schema and written by a single serialized writer.

#### Scenario: Malformed store file
- **WHEN** `connections.json` does not match the schema
- **THEN** the mismatch is logged and the store yields no connections

#### Scenario: Concurrent writes
- **WHEN** two connections are saved at the same time
- **THEN** both entries are present after the writes complete

### Requirement: Generic OAuth flow from a declared provider
Connecting SHALL use the provider's declared endpoints with the authorization-code flow and PKCE (S256), a single-use random `state` bound to the starting user's Slack id, expiring after 10 minutes and replacing that user's earlier one for the provider, the loopback redirect plus any declared redirect path, the provider's base scopes plus the selected features' scopes, and the provider's extra authorize parameters. The user SHALL complete it by pasting the redirected URL.

#### Scenario: Newer consent link
- **WHEN** a user gets a consent link, then a newer one for the same provider, and completes consent with the first
- **THEN** the paste is refused as an unknown link and only the newer link completes

#### Scenario: Consent link
- **WHEN** a user selects features and asks to connect
- **THEN** the consent link carries the S256 code challenge, a fresh `state`, the loopback redirect, the base and feature scopes, and the provider's authorize parameters

#### Scenario: Declared redirect path
- **WHEN** a user connects to a provider declaring `redirectPath: "/callback"`
- **THEN** the consent link's `redirect_uri` is `http://127.0.0.1/callback` and the code exchange sends the same value

#### Scenario: Pasted redirect with a path
- **WHEN** the user pastes `http://127.0.0.1/callback?code=…&state=…`
- **THEN** the code and state are read from it

#### Scenario: Pasted redirect with another path
- **WHEN** the user pastes `http://127.0.0.1?code=…&state=…` for a provider declaring `redirectPath: "/callback"`
- **THEN** the code and state are still read, since the single-use `state` is the check and the path is not

### Requirement: Completing a connection
The system SHALL accept a pasted URL only from the user who started the flow, exchange the code with the verifier, the declaring plugin's client id and, when the provider declares one, its client secret (read from that plugin's secrets file), apply every declared account check to the id-token claims, and store only the features whose scopes were granted. A provider declaring no account check SHALL need no id_token and its grant SHALL store no account identifier.

#### Scenario: Successful connect
- **WHEN** a user selects a feature, consents, and pastes the redirected URL within 10 minutes
- **THEN** an active grant with that feature is stored and the Home Tab shows the account

#### Scenario: Pasted by a different user
- **WHEN** a URL whose `state` belongs to user A is submitted by user B
- **THEN** the connection is refused and the state is invalidated

#### Scenario: Account check fails
- **WHEN** a declared account check fails on the id-token claims
- **THEN** the obtained token is revoked and the user sees a localized error

#### Scenario: Replayed or expired state
- **WHEN** the pasted URL's `state` is unknown, used, or older than 10 minutes
- **THEN** the connection is refused

#### Scenario: Scope declined on the consent screen
- **WHEN** the user declines a feature's scope at the provider
- **THEN** the grant does not list that feature

#### Scenario: Token exchange fails
- **WHEN** the token endpoint rejects the authorization code
- **THEN** no connection is stored and the user sees a localized error

#### Scenario: Pasted text is not a redirect URL
- **WHEN** the submitted text has no `code` or `state` parameter
- **THEN** the connection is refused without consuming the pending state

#### Scenario: Provider without an account check
- **WHEN** a user connects to a provider declaring no account check and the token response has no id_token
- **THEN** an active grant without an account identifier is stored and the Home Tab names the provider only

#### Scenario: Account check declared but no id_token
- **WHEN** a provider declares an account check and the token response has no id_token
- **THEN** the obtained token is revoked and the user sees a localized error

### Requirement: Token refresh and expiry
Access tokens SHALL be cached in memory until 60 seconds before expiry. Concurrent refreshes of one connection SHALL share one request. Only `invalid_grant` or a decryption failure SHALL mark the connection `expired`. Every decrypted refresh token and obtained access token SHALL be registered with the secret-redaction registry.

#### Scenario: Concurrent refresh
- **WHEN** two calls need a fresh access token for the same connection at once
- **THEN** exactly one refresh request is sent

#### Scenario: Revoked at the provider
- **WHEN** a refresh returns `invalid_grant`
- **THEN** the connection becomes `expired` and the Home Tab offers Reconnect

#### Scenario: Token endpoint unavailable
- **WHEN** a refresh gets a 503, a timeout or a network failure
- **THEN** the call fails and the connection stays `active`

#### Scenario: Resource API unavailable
- **WHEN** a request made with a connection's access token gets a 503 or a 401
- **THEN** the connection stays `active`

### Requirement: Disconnect and purge
Disconnecting SHALL call the provider's revoke endpoint when declared, with the declaring plugin's client id and, when declared, its client secret (logging a failure without surfacing it), delete the entry, and drop cached tokens. When the roster sync sees a deleted member with connections, the system SHALL do the same for each.

#### Scenario: User disconnects
- **WHEN** a user clicks Disconnect
- **THEN** the token is revoked and the entry no longer exists

#### Scenario: Revoke carries client credentials
- **WHEN** a user disconnects from a public-client provider with a revoke endpoint
- **THEN** the revoke request carries the token and `client_id`, and no `client_secret`

#### Scenario: Revoke for a confidential provider
- **WHEN** a user disconnects from a provider declaring a client secret key and a revoke endpoint
- **THEN** the revoke request carries the token, `client_id` and `client_secret`

#### Scenario: Revoke call fails
- **WHEN** a user clicks Disconnect and the provider's revoke endpoint errors or times out
- **THEN** the failure is logged, the entry is still deleted, and the section shows not connected

#### Scenario: Member deactivated
- **WHEN** the roster sync sees a connected member as deleted
- **THEN** their connections are revoked and deleted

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

### Requirement: Public client providers
A provider declaring no client secret key SHALL be treated as a public client: every token, refresh and revoke request SHALL carry `client_id` and no `client_secret`, and PKCE SHALL protect the code exchange as for every provider.

#### Scenario: Code exchange for a public client
- **WHEN** a user completes a connection to a provider declaring no client secret key
- **THEN** the token request carries `client_id` and the code verifier, and no `client_secret`

#### Scenario: Refresh for a public client
- **WHEN** the access token of a public-client connection is refreshed
- **THEN** the refresh request carries `client_id` and the refresh token, and no `client_secret`

#### Scenario: Missing client id
- **WHEN** a public-client provider's client id key is absent from the plugin's secrets
- **THEN** connecting fails with an error naming the missing key

### Requirement: Token request parameters
A provider's declared token parameters SHALL be added to the authorization-code exchange and to every refresh request, after the standard OAuth parameters, without replacing `grant_type`, `code`, `code_verifier`, `redirect_uri`, `refresh_token` or the client credentials.

#### Scenario: Resource indicator on exchange and refresh
- **WHEN** a provider declares `tokenParams: [["resource", "https://mcp.acme.example"]]`
- **THEN** both the code exchange and each refresh request carry `resource=https://mcp.acme.example`

#### Scenario: Token parameter naming a standard field
- **WHEN** a provider declares `tokenParams: [["grant_type", "password"]]`
- **THEN** the registration is refused

### Requirement: Rotated refresh tokens are never replayed
When a refresh returns a new refresh token, the system SHALL use that token for the connection's next refresh even if persisting it failed, and SHALL log a failed persist as an error.

#### Scenario: Persist fails after rotation
- **WHEN** a refresh returns refresh token R2 and writing R2 to the store fails
- **THEN** the next refresh in the same process sends R2, never the stored R1

#### Scenario: Rotation persisted
- **WHEN** a refresh returns refresh token R2 and the write succeeds
- **THEN** the store holds R2 encrypted and the next refresh sends R2

#### Scenario: Reconnect after a rotation
- **WHEN** a connection's refresh rotated to R2 and the user then reconnects, storing refresh token R3
- **THEN** the next refresh sends R3, never R2
