# plugin-connections Specification

## Purpose
The plugin SDK surface for user connections: provider and feature registration, the core-issued turn context, connection-gated tools with DM connect stubs, result redaction by default, and connections.fetch, through which core makes every authenticated request so plugins never hold a token.

## Requirements

### Requirement: Provider registration
`sdk.registerConnectionProvider(spec)` SHALL validate the spec with zod: https `authorizeUrl`, `tokenUrl` and optional `revokeUrl`; client id and secret key names; base scopes; optional authorize parameters; account checks; a non-empty `apiHosts` list. A provider key already registered by another plugin SHALL be refused.

#### Scenario: Duplicate provider key
- **WHEN** a second plugin registers provider `google`
- **THEN** the registration is refused and logged

#### Scenario: Non-https endpoint
- **WHEN** a provider declares an `http://` token URL
- **THEN** the registration is refused

#### Scenario: Empty API host list
- **WHEN** a provider declares no `apiHosts`
- **THEN** the registration is refused

### Requirement: Feature registration
`sdk.registerConnectionFeature({ provider, key, label, scopes })` SHALL register a feature of a provider the calling plugin registered. Re-registration on plugin reload SHALL replace that plugin's providers and features.

#### Scenario: Feature on an unregistered provider
- **WHEN** a plugin registers a feature for a provider key no plugin registered
- **THEN** the registration is refused and logged

#### Scenario: Feature on another plugin's provider
- **WHEN** a plugin registers a feature on a provider another plugin registered
- **THEN** the registration is refused

#### Scenario: Plugin reload
- **WHEN** a plugin reloads and registers a different feature set
- **THEN** only the new set is registered for that plugin

### Requirement: Core-issued turn context for plugin tools
Plugin tool handlers SHALL receive, as their second argument in place of the Agent SDK's `extra`, a turn context holding the turn's requester id, the conversation kind (`dm`, `group`, `channel` or `none`), and a call id issued by core for that tool call. Core SHALL track call ids only while their call runs. Cron, investigation, worker and plugin-initiated turns SHALL have conversation `none` and no requester.

#### Scenario: Context outlives the call
- **WHEN** a plugin keeps a `ctx` and uses it after the tool call returned
- **THEN** connection calls with it are refused

### Requirement: Connection-gated tool availability
A tool registered with `requires.connection: { provider, feature }` SHALL be registered for a turn only when the requester has an active grant listing that feature, the grant's contexts include the turn's conversation kind, and the grant's scopes include the feature's scopes. Outside a `dm` without such a grant the tool SHALL be absent, and the prompt SHALL state where the feature can be used.

#### Scenario: Granted user in a DM
- **WHEN** a user with a grant for `google:docs` messages Clack in a DM
- **THEN** the feature's tools are available for that turn

#### Scenario: Same user in a channel
- **WHEN** the same user mentions Clack in a channel
- **THEN** the feature's tools are absent and the prompt says the feature works in a direct message with Clack

#### Scenario: Grant for another feature only
- **WHEN** a user's Google grant lists only a different plugin's feature
- **THEN** this feature's tools are not registered

#### Scenario: Feature listed but scopes missing
- **WHEN** a user's grant lists the feature but lacks a scope the feature requires
- **THEN** the feature's tools are not registered for that turn

### Requirement: Connect stub in DMs
In a `dm` whose requester has no usable grant for a registered feature, core SHALL register a parameterless stub for that feature whose result tells Claude the user can connect, reconnect or add the feature from the Home Tab's Connected accounts.

#### Scenario: Ungranted user in a DM
- **WHEN** a user without the grant messages Clack in a DM
- **THEN** only the stub for that feature is registered

#### Scenario: Expired grant in a DM
- **WHEN** a user whose grant is expired messages Clack in a DM
- **THEN** the stub's result tells Claude the user can reconnect from the Home Tab

### Requirement: Core performs connection requests
`sdk.connections.fetch(ctx, provider, url, init)` SHALL refuse the request unless the call id is live, the requester's grant is usable for the calling tool's feature in the context's conversation, `url` is https with a host in the provider's `apiHosts`, and `init` has no `authorization` header. Otherwise it SHALL send the request with the requester's access token. No SDK member SHALL return a token to a plugin.

#### Scenario: Host outside the allowlist
- **WHEN** a plugin fetches a URL whose host is not in the provider's `apiHosts`
- **THEN** the request is refused and no token is sent

#### Scenario: Grant expired or missing
- **WHEN** a plugin calls `connections.fetch` for a feature whose grant is expired or absent
- **THEN** the request is refused with a reconnect error and no token is sent

#### Scenario: Plugin supplies its own authorization header
- **WHEN** a plugin passes an `authorization` header in `init`
- **THEN** the request is refused

#### Scenario: Normal call
- **WHEN** a granted tool fetches an allowed URL
- **THEN** core sends it with the requester's token and returns the status, the body and the response headers without `authorization`, `set-cookie` or `www-authenticate`

### Requirement: Connection tools redact results by default
A tool registered with `requires.connection` SHALL have its result recorded as `[redacted]` in persisted tool calls, error reports and transcripts unless its definition declares `redact: { result: false }`.

#### Scenario: Session file after a connection tool call
- **WHEN** a connection-gated tool returns document text and the session is persisted
- **THEN** the stored result is `[redacted]`

#### Scenario: Tool opts out of redaction
- **WHEN** a connection-gated tool whose definition declares `redact: { result: false }` returns document text
- **THEN** the stored result is the tool's output
