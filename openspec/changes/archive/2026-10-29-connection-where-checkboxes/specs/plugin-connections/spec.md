## MODIFIED Requirements

### Requirement: Feature registration
`sdk.registerConnectionFeature({ provider, key, label, scopes, defaultWhere?, defaultMinRole? })` SHALL register a feature of a provider the calling plugin registered. `defaultWhere` (places `dm`, `group`, `channel`, `scheduled`) SHALL be its Where default; `defaultMinRole` (a Clack role) its Minimum role default. A reload SHALL replace that plugin's providers and features.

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
- **WHEN** a plugin registers a feature with `defaultWhere: ["anywhere"]` or `defaultWhere: "dm"`
- **THEN** the registration is refused

#### Scenario: Default without DMs
- **WHEN** a plugin registers a feature with `defaultWhere: ["channel"]`
- **THEN** the feature's default Where value is DMs and channels

#### Scenario: Invalid default minimum role
- **WHEN** a plugin registers a feature with `defaultMinRole: "system"`
- **THEN** the registration is refused

### Requirement: Core-issued turn context for plugin tools
Plugin tool handlers SHALL receive, as their second argument instead of the SDK's `extra`, a turn context: the requester id, the conversation kind (`dm`, `group`, `channel` or `none`), and a core-issued call id, tracked only while its call runs. Scheduled, investigation, worker and plugin-initiated turns SHALL have conversation `none` and no requester, except a scheduled run that uses a connection.

#### Scenario: Context outlives the call
- **WHEN** a plugin keeps a `ctx` and uses it after the tool call returned
- **THEN** connection calls with it are refused

#### Scenario: Scheduled run using a connection
- **WHEN** a job created by user A uses a connection feature during its run, whoever started the run
- **THEN** the tool's context names A as requester and its conversation is `none`

#### Scenario: Other plugin tools in that run
- **WHEN** the same run also calls a plugin tool that is not connection-gated
- **THEN** that tool's context names A as requester too, since the turn context is issued once per turn

### Requirement: Connection-gated tool availability
A tool registered with `requires.connection: { provider, feature }` SHALL be registered in full only for an addressed turn (see "Addressed turns") whose requester's active grant lists the feature with its scopes and whose permissions allow the turn, or for a scheduled run that may use the feature with its creator's grant. Any other turn SHALL get neither the full tool nor its connect stub; it MAY get the tool in shared mode (see "Shared resource reads").

#### Scenario: Granted user in a DM
- **WHEN** a user with a grant for `google:docs` messages Clack in a DM
- **THEN** the feature's tools are available for that turn

#### Scenario: Same user in a channel
- **WHEN** the same user mentions Clack in a channel or a channel thread, and the feature's Where value includes channels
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
- **WHEN** a user with a usable `google:calendar-edit` grant mentions Clack in a channel thread and the feature's Where value is DMs only
- **THEN** the feature's full tools are not registered for that turn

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
- **WHEN** a scheduled job created by a granted user fires and the feature's Where value does not include Scheduled jobs
- **THEN** no full connection tool or stub is registered

#### Scenario: Reply in a scheduled job's thread
- **WHEN** a user replies to Clack in the thread of a job's post and Clack takes the turn
- **THEN** the turn is addressed, uses the replying user's own grant, and the feature's Where value is checked against the thread's conversation kind, not the Scheduled jobs box

#### Scenario: Message without a user
- **WHEN** Clack takes a thread reply whose message carries no user id
- **THEN** the turn has no requester and is not addressed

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
- **WHEN** a user mentions Clack in a channel and the feature's Where value is DMs only, whether or not the user has a grant
- **THEN** the stub's result says the feature only works in a DM with Clack, and gives no connect advice

### Requirement: Prompt note for unaddressed turns
When a turn has a requester but is not addressed, is not a scheduled run whose feature's Where value includes Scheduled jobs (that run gets the status note of "Connection decisions are explained and recorded" instead), and a registered feature exists with connections enabled, the prompt SHALL state that the feature can be used when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack). A turn with no requester SHALL get no note.

#### Scenario: Auto-respond turn asked for a Doc
- **WHEN** an auto-respond turn's message asks for a Google Doc
- **THEN** the prompt says Docs works when the person asks Clack directly, and no full Docs tool is registered

#### Scenario: User-created schedule
- **WHEN** a scheduled job created by a user fires and the feature's Where value does not include Scheduled jobs
- **THEN** the prompt says the feature works when the person asks Clack directly

#### Scenario: System schedule
- **WHEN** a system scheduled job runs
- **THEN** the prompt carries no connection note

### Requirement: Connection decisions are explained and recorded
The system SHALL tell Claude why a connection feature is not usable for the turn's requester, or for a scheduled run's creator (not connected, expired, feature not granted, a missing scope, or not permitted here with the denying permission's reason), and why a resource shared in the thread can't be re-read (its grantor's connection is no longer usable, naming the grantor). Each persisted assistant turn SHALL record the turn's connection decisions, with no token and no resource content.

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
- **THEN** that turn's persisted record answers it without the SDK transcript: whether the turn was addressed or a scheduled run, the outcome and reason per feature for the user whose grant it would use, and the thread's shared Docs with their grantors and whether each grantor was usable

#### Scenario: Denied by a permission
- **WHEN** a permission denies Calendar edit for an addressed turn
- **THEN** the turn's record lists the feature as `not_permitted` with the denying permission's id

#### Scenario: Scheduled run whose creator's grant expired
- **WHEN** a job whose feature allows Scheduled jobs fires and its creator's grant has expired
- **THEN** no full tool or stub is registered, the prompt says the creator's connection has expired, and the run's record lists the feature as `expired`

### Requirement: Shared reads follow the feature's permissions
In a turn that any permission of a feature denies, no resource shared in the thread SHALL be re-read through that feature, and the feature's shareable tools SHALL NOT be registered in shared mode.

#### Scenario: Shared Doc where the feature is denied
- **WHEN** a channel thread holds a usable Doc grant and an admin then sets Docs' Where value to DMs only
- **THEN** no later turn in that thread gets `read_doc` in shared mode

#### Scenario: Scheduled run without the Scheduled jobs box
- **WHEN** a job's thread holds a usable Doc grant from another user and the job fires while Docs' Where value does not include Scheduled jobs
- **THEN** the run gets `read_doc` in neither full nor shared mode

#### Scenario: Granted user's own read of a shared Doc in a denied turn
- **WHEN** a user with their own Docs grant asks in that thread for the shared Doc
- **THEN** `read_doc` is not registered in full or shared mode, and the stub says Docs only works in a DM with Clack

### Requirement: Shareable connection tools
A plugin SHALL be able to declare a connection-gated tool shareable in a thread, naming the argument that identifies the resource and a parser to a resource id. When such a tool, registered in full, returns a non-error result with the turn's own grant (the requester's, or the job creator's in a scheduled run), core SHALL record a connection resource grant (feature, resource id, that user as grantor) on the turn's session. Plugins SHALL have no SDK member that reads or writes a session's grants.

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

## ADDED Requirements

### Requirement: Scheduled runs use the creator's grant
A scheduled run of a job with a creator (`createdBy` set) SHALL be able to use a feature when the feature's Where value includes Scheduled jobs, the creator's grant makes the feature usable, and the creator's role meets the feature's Minimum role. The run SHALL use the creator's grant whatever the job's destination and whoever started the run (the scheduler or a run-now). Group DMs and Channels SHALL NOT be consulted. A job without a creator SHALL never use a connection.

#### Scenario: Creator's job posts to a channel
- **WHEN** user A's job, posting to a channel, fires and Docs allows DMs and Scheduled jobs only
- **THEN** the run's Docs tools are registered and act with A's grant

#### Scenario: Box not ticked
- **WHEN** the same job fires and Docs allows DMs, Group DMs and Channels but not Scheduled jobs
- **THEN** no Docs tool is registered in full

#### Scenario: Run-now by another user
- **WHEN** user B runs user A's job now and the feature allows Scheduled jobs
- **THEN** the run's connection tools act with A's grant, never B's

#### Scenario: System job
- **WHEN** a plugin-managed or core system job fires
- **THEN** no connection tool, stub or note is registered

#### Scenario: Shared Doc from a scheduled run
- **WHEN** a channel job's run reads a Doc with its creator's grant through a shareable tool
- **THEN** the Doc is recorded on the run's session with the creator as grantor

### Requirement: Staged actions from a scheduled run
A connection action staged from a scheduled run (see `sdk.connections.stageAction`) SHALL post its Confirm/Cancel prompt as a direct message from Clack to the job's creator, whatever the job's destination, and only the creator SHALL be able to confirm it. Nothing SHALL be written to the provider until the creator confirms. The click SHALL be checked as a DM turn of the creator.

#### Scenario: Channel job stages a calendar event
- **WHEN** user A's job posting to a channel calls `create_event` with A's grant
- **THEN** A receives the confirmation prompt in their DM with Clack, nothing is posted in the channel, and the event is created only after A clicks Confirm

#### Scenario: Channelless job stages an action
- **WHEN** a job with no destination channel stages an action with its creator's grant
- **THEN** the prompt is posted in the creator's DM with Clack, not refused for lack of a conversation

#### Scenario: Someone else clicks Confirm
- **WHEN** a user other than the creator clicks the prompt's Confirm
- **THEN** nothing is written and the action stays pending

#### Scenario: Creator's DM cannot be reached
- **WHEN** opening the creator's DM or posting the prompt there fails
- **THEN** no pending action is kept, nothing is written, and the tool result tells Claude the prompt could not be posted and why
