# plugin-connections Specification

## Purpose
The plugin SDK surface for user connections: provider and feature registration, the core-issued turn context, connection-gated tools registered for turns addressed to Clack with connect stubs standing in for unusable grants, resources shared in a thread and re-read through their grantor's connection, result redaction by default, and connections.fetch, through which core makes every authenticated request so plugins never hold a token.

## Requirements

### Requirement: Provider registration
`sdk.registerConnectionProvider(spec)` SHALL validate the spec with zod: https `authorizeUrl`, `tokenUrl` and optional `revokeUrl`; a client id key name and an optional client secret key name; base scopes; optional authorize parameters; optional token parameters; an optional redirect path starting with `/`; optional account checks; a non-empty `apiHosts` list. A provider key already registered by another plugin SHALL be refused.

#### Scenario: Duplicate provider key
- **WHEN** a second plugin registers provider `google`
- **THEN** the registration is refused and logged

#### Scenario: Non-https endpoint
- **WHEN** a provider declares an `http://` token URL
- **THEN** the registration is refused

#### Scenario: Empty API host list
- **WHEN** a provider declares no `apiHosts`
- **THEN** the registration is refused

#### Scenario: Public client provider
- **WHEN** a provider declares a client id key, no client secret key, no account check, `redirectPath: "/callback"` and `tokenParams: [["resource", "https://mcp.acme.example"]]`
- **THEN** the registration succeeds

#### Scenario: Redirect path without a leading slash
- **WHEN** a provider declares `redirectPath: "callback"`
- **THEN** the registration is refused

#### Scenario: Token parameter naming a standard field
- **WHEN** a provider declares `tokenParams: [["client_id", "other"]]`
- **THEN** the registration is refused

### Requirement: Feature registration
`sdk.registerConnectionFeature({ provider, key, label, scopes, defaultWhere? })` SHALL register a feature of a provider the calling plugin registered, with `defaultWhere` (`dm`, `private` or `anywhere`) as the default of its Where permission. Re-registration on plugin reload SHALL replace that plugin's providers, features and permissions.

#### Scenario: Feature on an unregistered provider
- **WHEN** a plugin registers a feature for a provider key no plugin registered
- **THEN** the registration is refused and logged

#### Scenario: Feature on another plugin's provider
- **WHEN** a plugin registers a feature on a provider another plugin registered
- **THEN** the registration is refused

#### Scenario: Plugin reload
- **WHEN** a plugin reloads and registers a different feature set
- **THEN** only the new set is registered for that plugin

#### Scenario: Invalid default Where value
- **WHEN** a plugin registers a feature with `defaultWhere: "channel"`
- **THEN** the registration is refused

### Requirement: Core-issued turn context for plugin tools
Plugin tool handlers SHALL receive, as their second argument in place of the Agent SDK's `extra`, a turn context holding the turn's requester id, the conversation kind (`dm`, `group`, `channel` or `none`), and a call id issued by core for that tool call. Core SHALL track call ids only while their call runs. Cron, investigation, worker and plugin-initiated turns SHALL have conversation `none` and no requester.

#### Scenario: Context outlives the call
- **WHEN** a plugin keeps a `ctx` and uses it after the tool call returned
- **THEN** connection calls with it are refused

### Requirement: Connection-gated tool availability
A tool registered with `requires.connection: { provider, feature }` SHALL be registered in full for a turn only when the turn is addressed (see "Addressed turns"), its requester has an active grant that lists the feature and whose granted scopes include the feature's scopes, and every permission applying to the feature allows the turn. A turn that is not addressed SHALL get neither the full tool nor its connect stub; it MAY get the tool in shared mode (see "Shared resource reads").

#### Scenario: Granted user in a DM
- **WHEN** a user with a grant for `google:docs` messages Clack in a DM
- **THEN** the feature's tools are available for that turn

#### Scenario: Same user in a channel
- **WHEN** the same user mentions Clack in a channel or a channel thread, and the feature's permissions allow channels
- **THEN** the feature's tools are available for that turn, acting with that user's grant

#### Scenario: Granted user in a thread someone else started
- **WHEN** a granted user replies with a Docs link in a channel thread another user started with Clack, and Clack takes the turn
- **THEN** the feature's tools are available for that turn, acting with the replying user's grant

#### Scenario: Another user in the same thread
- **WHEN** a user without a grant mentions Clack in the thread where a granted user just used the feature
- **THEN** the feature's full tools are not registered for that turn

#### Scenario: Grant for another feature only
- **WHEN** a user's Google grant lists only a different plugin's feature
- **THEN** this feature's tools are not registered

#### Scenario: Feature listed but scopes missing
- **WHEN** a user's grant lists the feature but lacks a scope the feature requires
- **THEN** the feature's tools are not registered for that turn

#### Scenario: Granted user where a permission denies
- **WHEN** a user with a usable `google:calendar-edit` grant mentions Clack in a channel thread and the feature's Where value is `dm`
- **THEN** the feature's full tools are not registered for that turn

### Requirement: Connect stub in addressed turns
In an addressed turn whose requester has no usable grant for a registered feature, or whose turn a permission of the feature denies, core SHALL register a parameterless stub for that feature, in any conversation kind. When a permission denies, its result SHALL say the feature is not available here and why; otherwise it SHALL tell Claude the user can connect, reconnect or add the feature from the Home Tab's Connected accounts.

#### Scenario: Ungranted user in a DM
- **WHEN** a user without the grant messages Clack in a DM
- **THEN** the stub for that feature is registered and none of the feature's full tools

#### Scenario: Ungranted user in a channel
- **WHEN** a user without the grant mentions Clack in a channel
- **THEN** the stub for that feature is registered and none of the feature's full tools

#### Scenario: Expired grant in a DM
- **WHEN** a user whose grant is expired messages Clack in a DM
- **THEN** the stub's result tells Claude the user can reconnect from the Home Tab

#### Scenario: Denied by the Where permission
- **WHEN** a user mentions Clack in a channel and the feature's Where value is `dm`, whether or not the user has a grant
- **THEN** the stub's result says the feature only works in a DM with Clack, and gives no connect advice

### Requirement: Core performs connection requests
`sdk.connections.fetch(ctx, provider, url, init)` SHALL refuse the request unless the call id is live, the grant core assigned to the call (the requester's, or the sharer's for a shared resource read) is usable for the calling tool's feature, `url` is https with a host in the provider's `apiHosts`, and `init` has no `authorization` header. Otherwise it SHALL send the request with that grant's access token. No SDK member SHALL return a token to a plugin.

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

#### Scenario: Shared resource read
- **WHEN** a tool in shared mode fetches for a resource shared in the thread
- **THEN** core sends the request with the sharer's token, never the current requester's

### Requirement: Connection tools redact results by default
A tool registered with `requires.connection` SHALL have its result recorded as `[redacted]` in persisted tool calls, error reports and transcripts unless its definition declares `redact: { result: false }`.

#### Scenario: Session file after a connection tool call
- **WHEN** a connection-gated tool returns document text and the session is persisted
- **THEN** the stored result is `[redacted]`

#### Scenario: Tool opts out of redaction
- **WHEN** a connection-gated tool whose definition declares `redact: { result: false }` returns document text
- **THEN** the stored result is the tool's output

### Requirement: Addressed turns
A turn SHALL be addressed when its requester is a real Slack user who wrote the message Clack is answering, delivered as a direct message, an @mention, a reaction, or a thread reply Clack takes up (whoever started the thread). Auto-respond on a message not aimed at Clack, channel-conversation replies, scheduled runs, investigation rounds, plugin turns and system runs SHALL NOT be addressed.

#### Scenario: Reply continuing a mention thread
- **WHEN** the user who mentioned Clack replies in that thread without mentioning it again and Clack takes the turn
- **THEN** the turn is addressed and uses that user's grant

#### Scenario: Reaction trigger
- **WHEN** a granted user reacts with a trigger emoji on a message
- **THEN** the turn is addressed and the feature's tools act with that user's grant

#### Scenario: Reply in a reaction conversation
- **WHEN** the reactor replies in the conversation their reaction started and Clack takes the turn
- **THEN** the turn is addressed and uses the reactor's grant

#### Scenario: Auto-respond turn
- **WHEN** an auto-respond rule makes Clack answer a granted user's top-level message that did not address Clack
- **THEN** no full connection tool or stub is registered

#### Scenario: Investigation round
- **WHEN** an investigation round runs for its requester
- **THEN** no full connection tool or stub is registered

#### Scenario: User's own schedule
- **WHEN** a scheduled job created by a granted user fires
- **THEN** no full connection tool or stub is registered

#### Scenario: Message without a user
- **WHEN** Clack takes a thread reply whose message carries no user id
- **THEN** the turn has no requester and is not addressed

### Requirement: Prompt note for unaddressed turns
When a turn has a requester but is not addressed, and a registered feature exists with connections enabled, the prompt SHALL state that the feature can be used when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack). A turn with no requester SHALL get no note.

#### Scenario: Auto-respond turn asked for a Doc
- **WHEN** an auto-respond turn's message asks for a Google Doc
- **THEN** the prompt says Docs works when the person asks Clack directly, and no full Docs tool is registered

#### Scenario: User-created schedule
- **WHEN** a scheduled job created by a user fires
- **THEN** the prompt says the feature works when the person asks Clack directly

#### Scenario: System schedule
- **WHEN** a system scheduled job runs
- **THEN** the prompt carries no connection note

### Requirement: Shareable connection tools
A plugin SHALL be able to declare a connection-gated tool shareable in a thread, naming the argument that identifies the resource and a parser to a resource id. When such a tool, registered in full, returns a non-error result with the requester's own grant, core SHALL record a connection resource grant (feature, resource id, requester as grantor) on the turn's session. Plugins SHALL have no SDK member that reads or writes a session's grants.

#### Scenario: Doc read in a channel thread
- **WHEN** a granted user's turn reads a Doc with `read_doc` in a channel thread
- **THEN** a grant for that Doc is recorded on the thread's session with that user as grantor

#### Scenario: Failed read
- **WHEN** a shareable tool returns an error result
- **THEN** nothing is recorded

#### Scenario: Non-shareable tool
- **WHEN** a granted user's turn runs `search_drive`
- **THEN** nothing is recorded

#### Scenario: Read through another grantor
- **WHEN** a call reads a resource with another user's grant
- **THEN** no grant is recorded for the caller

### Requirement: Shared resource reads
A call of a shareable tool whose parsed resource id has a grant on the session with a usable grantor SHALL run with that grantor's grant, in full or shared mode. For a turn with a requester whose own grant does not register the tool in full, core SHALL register it in shared mode when the session holds such grants for its feature: its description lists those resources, and a call for any other resource SHALL be refused before the plugin's handler runs.

#### Scenario: Another user re-reads a shared Doc
- **WHEN** a user without a Google grant asks in a thread where another user read a Doc
- **THEN** `read_doc` is available for that Doc only and reads it with the grantor's grant

#### Scenario: Another Doc requested
- **WHEN** that user asks `read_doc` for a Doc with no grant in the thread
- **THEN** the call is refused without reaching the plugin

#### Scenario: Search stays private
- **WHEN** a turn in that thread has no usable grant of its own
- **THEN** `search_drive` is not registered in any mode

#### Scenario: Granted user reads a shared Doc
- **WHEN** a user with their own grant calls their full `read_doc` for a Doc another user's grant covers in the thread
- **THEN** the call runs with the grantor's grant

#### Scenario: Grantor disconnects
- **WHEN** the grantor disconnects or their grant expires or loses the feature
- **THEN** their resources are not readable through them, and no later turn gets the tool in shared mode for them

#### Scenario: Re-shared after the grantor left
- **WHEN** a granted user reads a Doc whose recorded grantor's grant is no longer usable
- **THEN** the read runs with the user's own grant and the Doc's grant names them as grantor

#### Scenario: Unaddressed turn in the thread
- **WHEN** an auto-respond turn runs in a thread holding a usable Doc grant
- **THEN** `read_doc` is available in shared mode for that Doc

### Requirement: Shared mode alongside the stub and the note
A turn that gets a feature's tool in shared mode SHALL still get that feature's connect stub when addressed, and SHALL get, instead of the unaddressed-turn note, a note that the listed resources can be re-read and anything else needs the person to ask Clack directly.

#### Scenario: Addressed ungranted user with a shared Doc
- **WHEN** an ungranted user mentions Clack in a thread holding a usable Doc grant
- **THEN** `read_doc` is registered in shared mode and the connect stub is registered too

#### Scenario: Unaddressed turn with a shared Doc
- **WHEN** an auto-respond turn with a requester runs in a thread holding a usable Doc grant
- **THEN** `read_doc` is registered in shared mode and the prompt says only the listed Docs can be re-read

### Requirement: Connection decisions are explained and recorded
The system SHALL tell Claude why a connection feature is not usable for the turn's requester (not connected, expired, feature not granted, a missing scope, or not permitted here with the denying permission's reason) and why a resource shared in the thread can't be re-read (its grantor's connection is no longer usable, naming the grantor). Each persisted assistant turn SHALL record the turn's connection decisions, with no token and no resource content.

#### Scenario: Expired connection
- **WHEN** an addressed turn's requester has an expired Google grant
- **THEN** the connect stub's message says the connection has expired and how to reconnect
- **AND** the turn's record lists the docs feature as `expired`

#### Scenario: Feature not granted
- **WHEN** the requester's grant is active but doesn't include the docs feature
- **THEN** the connect stub's message says the connection doesn't include Google Docs and how to add it

#### Scenario: Shared Doc whose grantor left
- **WHEN** a Doc was shared in the thread by user A, A's grant has since expired, and user B asks to read it
- **THEN** the refusal Claude receives names the Doc and says A's connection is no longer usable, so it can't be re-read until someone with access reads it again
- **AND** the turn's record lists that shared Doc with grantor A and `usable: false`

#### Scenario: Debugging after the fact
- **WHEN** someone later asks why Clack couldn't read a Doc on a past turn
- **THEN** that turn's persisted record answers it without the SDK transcript: whether the turn was addressed, the requester's outcome and reason per feature, and the thread's shared Docs with their grantors and whether each grantor was usable

#### Scenario: Denied by a permission
- **WHEN** a permission denies Calendar edit for an addressed turn
- **THEN** the turn's record lists the feature as `not_permitted` with the denying permission's id

### Requirement: Shared reads follow the feature's permissions
In a turn that any permission applying to a feature denies, no resource shared in the thread SHALL be re-read through that feature, and the feature's shareable tools SHALL NOT be registered in shared mode.

#### Scenario: Shared Doc where the feature is denied
- **WHEN** a channel thread holds a usable Doc grant and an admin then sets Docs' Where value to `dm`
- **THEN** no later turn in that thread gets `read_doc` in shared mode

#### Scenario: Granted user's own read of a shared Doc in a denied turn
- **WHEN** a user with their own Docs grant asks in that thread for the shared Doc
- **THEN** `read_doc` is not registered in full or shared mode, and the stub says Docs only works in a DM with Clack
