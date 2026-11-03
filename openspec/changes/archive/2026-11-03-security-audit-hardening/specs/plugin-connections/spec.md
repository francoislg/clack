## ADDED Requirements

### Requirement: Grantor unshares a thread resource

Core SHALL register an `unshare_connection_resource` tool in a turn whose requester is the grantor of at least one connection resource grant on the session. Called with a resource (as the shareable tool's resource argument accepts it), it SHALL remove that grant when the requester is its grantor, and refuse otherwise. Plugins SHALL have no part in it.

#### Scenario: Grantor unshares a Doc

- **WHEN** user A, who read Doc D in a channel thread, asks Clack in that thread to stop sharing D
- **THEN** the grant for D is removed from the session
- **AND** a later turn by user B in that thread gets no shared-mode `read_doc` for D

#### Scenario: Someone else asks to unshare

- **WHEN** user B asks to unshare Doc D, which A shared
- **THEN** the call is refused and the grant stays

#### Scenario: Requester shared nothing

- **WHEN** a turn's requester is not the grantor of any resource on the session
- **THEN** `unshare_connection_resource` is not registered

#### Scenario: Re-shared after unshare

- **WHEN** A unshares D and later reads D again in an addressed turn
- **THEN** a new grant for D is recorded with A as grantor

### Requirement: Providers with account checks declare id-token issuers

A provider that declares account checks SHALL also declare the id-token issuers it accepts; registering one without them SHALL fail with an error naming the provider.

#### Scenario: Google provider

- **WHEN** the Google plugin registers its provider with `hd` and `email_verified` checks
- **THEN** it declares `accounts.google.com` and `https://accounts.google.com` as issuers

#### Scenario: Missing issuers

- **WHEN** a plugin registers a provider with account checks and no issuers
- **THEN** registration fails and the plugin's error names the provider

### Requirement: Authorize parameters cannot override the flow

Provider registration SHALL refuse `authorizeParams` that name `client_id`, `redirect_uri`, `response_type`, `state`, `code_challenge`, `code_challenge_method` or `scope`, as it does for reserved token parameters.

#### Scenario: Plugin sets state

- **WHEN** a plugin registers a provider with `authorizeParams: { state: "x" }`
- **THEN** registration fails and the plugin's error names the parameter

### Requirement: Connection requests use the default port and a bounded body

Core SHALL refuse a connection request whose URL names a port other than 443. It SHALL stop reading a response body past 25 MB and return an error to the tool instead of the truncated body.

#### Scenario: Explicit non-default port

- **WHEN** a tool fetches `https://www.googleapis.com:8443/drive/v3/files`
- **THEN** the request is refused before any network call

#### Scenario: Oversized response

- **WHEN** a provider returns a body larger than 25 MB
- **THEN** the tool receives an error naming the limit and no partial body
