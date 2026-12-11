# user-connections Specification

## Purpose
Per-user connections to external services: one generic OAuth authorization-code flow with PKCE run by core from a plugin's provider declaration, an encrypted store of refresh tokens in the credentials directory, token refresh and expiry, disconnect and purge, and grants that record the approved features a requester can use in any turn addressed to Clack.

## Requirements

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
Connecting SHALL use the provider's declared endpoints with the authorization-code flow and PKCE (S256), a single-use random `state` bound to the starting user's Slack id, expiring after 10 minutes and replacing that user's earlier one for the provider, the redirect chosen for the provider, the provider's base scopes plus the selected features' scopes, and the provider's extra authorize parameters.

#### Scenario: Newer consent link
- **WHEN** a user gets a consent link, then a newer one for the same provider, and completes consent with the first
- **THEN** the paste is refused as an unknown link and only the newer link completes

#### Scenario: Consent link
- **WHEN** a user selects features and asks to connect
- **THEN** the consent link carries the S256 code challenge, a fresh `state`, the chosen redirect, the base and feature scopes, and the provider's authorize parameters

#### Scenario: Declared redirect path
- **WHEN** a user connects to a provider declaring `redirectPath: "/callback"` that does not use the relay
- **THEN** the consent link's `redirect_uri` is `http://127.0.0.1/callback` and the code exchange sends the same value

#### Scenario: Pasted redirect with a path
- **WHEN** the user pastes `http://127.0.0.1/callback?code=…&state=…`
- **THEN** the code and state are read from it

#### Scenario: Pasted redirect with another path
- **WHEN** the user pastes `http://127.0.0.1?code=…&state=…` for a provider declaring `redirectPath: "/callback"`
- **THEN** the code and state are still read, since the single-use `state` is the check and the path is not

### Requirement: Completing a connection
The system SHALL complete a flow from a URL pasted by the user who started it or from a result claimed from the relay for its `state`, exchange the code with the verifier, the plugin's client id and any declared client secret (read from the plugin's secrets file), apply every declared account check to the id-token claims, and store only the features whose scopes were granted. A provider declaring no account check SHALL need no id_token and its grant SHALL store no account identifier.

#### Scenario: Successful connect
- **WHEN** a user selects a feature, consents, and pastes the redirected URL within 10 minutes
- **THEN** an active grant with that feature is stored and the Home Tab shows the account

#### Scenario: Successful connect through the relay
- **WHEN** a user consents to a provider that uses the relay, and Clack claims the code within 10 minutes
- **THEN** an active grant is stored for the user the `state` belongs to, with no paste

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

### Requirement: Redirect choice
A provider listed in `connections.relay.providers` SHALL use the relay's `<url>/callback` as `redirect_uri` for both the consent link and the code exchange; every other provider SHALL use `http://127.0.0.1` plus its declared redirect path. With the relay configured, a paste SHALL be accepted on the relay's origin for a relay provider and on the loopback origin otherwise. The connect modal SHALL show the paste input only when no relay `state` was registered for its consent link.

#### Scenario: Relay provider
- **WHEN** `connections.relay` lists `google` and a user connects Google
- **THEN** the consent link and the code exchange both send `https://relay.acme.example/callback`

#### Scenario: Provider not listed
- **WHEN** `connections.relay` lists only `google` and a user connects another provider
- **THEN** that provider keeps the loopback redirect and the paste

#### Scenario: Relay registered
- **WHEN** the relay registers the `state` of a consent link
- **THEN** the modal shows the consent button and a note that it updates on its own, with no paste input and no Finish button

#### Scenario: Pasted relay URL
- **WHEN** registration failed and a user of a relay provider pastes the relay callback URL from the browser's address bar
- **THEN** the connection completes from the pasted code and state as with a loopback paste

### Requirement: Relay configuration
`connections.relay` SHALL be validated at boot with a fail-fast schema: an https `url` on the default port and a non-empty `providers` list. The shared secret SHALL be read from the secure directory, never from `data/`. A configured relay without a secret SHALL fail boot with an error naming the missing secret.

#### Scenario: Non-https relay URL
- **WHEN** `connections.relay.url` is `http://relay.acme.example`
- **THEN** boot fails with an error naming `connections.relay.url`

#### Scenario: Relay not configured
- **WHEN** `connections.relay` is absent
- **THEN** every provider uses the loopback paste and Clack makes no request to a relay

### Requirement: Relay registration and claiming
Building a consent link for a relay provider SHALL register its `state` with the relay before the link is shown. While any relay `state` is pending, Clack SHALL poll the relay at a fixed interval with every pending state and SHALL stop polling when none is pending. A claimed code SHALL complete the flow; a claimed provider error SHALL consume the `state` and report the error to the user.

#### Scenario: Registration fails
- **WHEN** the relay is unreachable while a consent link is built
- **THEN** the modal still shows the consent button and the paste input, with a note that the automatic return is unavailable

#### Scenario: No pending connects
- **WHEN** no relay `state` is pending
- **THEN** Clack sends no request to the relay

#### Scenario: Consent cancelled at the provider
- **WHEN** Clack claims `error=access_denied` for a pending `state`
- **THEN** the state is consumed and the user sees a localized "connection cancelled" error

#### Scenario: Relay down while polling
- **WHEN** a poll fails
- **THEN** the failure is logged once per outage and polling continues until the states expire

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

### Requirement: Disconnect removes private downloads
Disconnecting a provider, and a roster purge, SHALL delete every private downloads folder of the user (`data/downloads/private+<userId>+<sessionId>/`, every session) with its files and their ledger entries.

#### Scenario: User disconnects after reading Drive PDFs
- **WHEN** a user who opened Drive PDFs in two threads disconnects Google
- **THEN** neither of their two private downloads folders exists any more

#### Scenario: Other users untouched
- **WHEN** Alice disconnects
- **THEN** Bob's private downloads and every shared session folder are unchanged
