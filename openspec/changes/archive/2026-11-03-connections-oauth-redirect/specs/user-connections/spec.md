## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Redirect choice
A provider listed in `connections.relay.providers` SHALL use the relay's `<url>/callback` as `redirect_uri` for both the consent link and the code exchange; every other provider SHALL use `http://127.0.0.1` plus its declared redirect path. With the relay configured, the paste fallback SHALL accept a URL on the relay's origin for a relay provider and on the loopback origin otherwise.

#### Scenario: Relay provider
- **WHEN** `connections.relay` lists `google` and a user connects Google
- **THEN** the consent link and the code exchange both send `https://relay.acme.example/callback`

#### Scenario: Provider not listed
- **WHEN** `connections.relay` lists only `google` and a user connects another provider
- **THEN** that provider keeps the loopback redirect and the paste

#### Scenario: Pasted relay URL
- **WHEN** a user of a relay provider pastes the relay callback URL from the browser's address bar before Clack claims it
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
- **THEN** the failure is logged once per outage, polling continues until the states expire, and a paste still completes the flow
