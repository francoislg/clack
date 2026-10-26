# Spec Delta

## ADDED Requirements

### Requirement: Shared reads follow the feature's permissions
In a turn that any permission applying to a feature denies, no resource shared in the thread SHALL be re-read through that feature, and the feature's shareable tools SHALL NOT be registered in shared mode.

#### Scenario: Shared Doc where the feature is denied
- **WHEN** a channel thread holds a usable Doc grant and an admin then sets Docs' Where value to `dm`
- **THEN** no later turn in that thread gets `read_doc` in shared mode

#### Scenario: Granted user's own read of a shared Doc in a denied turn
- **WHEN** a user with their own Docs grant asks in that thread for the shared Doc
- **THEN** `read_doc` is not registered in full or shared mode, and the stub says Docs only works in a DM with Clack

## MODIFIED Requirements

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
