## MODIFIED Requirements

### Requirement: Handler Routing Decision

Slack handlers that today spawn a Claude run for incoming triggers (`mention`, `dmActions`, `autoRespond`, `newQuery`, and the change-thread follow-up paths) SHALL consult the active-runs registry before constructing a new run. A message SHALL be pushed into a registered run only when its author is that run's requester; any other author's message SHALL be queued per the "Queued turns for other users" requirement.

#### Scenario: Existing run accepts the update

- **WHEN** a Slack handler is invoked for `(channelId, threadTs)` with text `T` from user `A`
- **AND** the registry contains a `ClaudeRunHandle` for that key whose requester is `A`
- **THEN** the handler calls `handle.sendUpdate(T)`
- **AND** does NOT construct a new `ClaudeRunHandle`
- **AND** does NOT create a new streamer or perform fresh delivery setup

#### Scenario: Another user's message is not pushed

- **WHEN** a Slack handler is invoked for `(channelId, threadTs)` with text from user `B`
- **AND** the registry contains a `ClaudeRunHandle` for that key whose requester is `A`
- **THEN** the handler does NOT call `handle.sendUpdate`
- **AND** queues the message as `B`'s own turn

#### Scenario: Existing run rejects the update — fall through

- **WHEN** a Slack handler invokes `handle.sendUpdate(T)` and the call rejects
- **THEN** the handler proceeds with its normal path: spawn a fresh `ClaudeRunHandle` (which will resume from the persisted `sdkSessionId`)

#### Scenario: No existing run — spawn fresh

- **WHEN** a Slack handler is invoked and the registry has no entry for `(channelId, threadTs)`
- **THEN** the handler constructs a fresh `ClaudeRunHandle` using the existing path

### Requirement: Registry Replaces Prior Tracking Mechanisms

The active-runs registry SHALL be the only place that tracks which Claude runs are currently in flight per thread. The prior `inFlightRequests` registry, `withInFlightTracking` wrapper, `processingThreads` Set in `autoRespond`, and `activeChange.abortController` field SHALL no longer be used for cancellation lookups.

#### Scenario: Stop pipeline uses the registry

- **WHEN** the stop pipeline is invoked for `(channelId, threadTs)`
- **THEN** it looks up the active-runs registry for that key
- **AND** if a handle is registered, calls `handle.stop("user requested")`
- **AND** does NOT iterate any other in-flight registry

#### Scenario: messageChanged uses the registry

- **WHEN** a `message_changed` event arrives for a message that is the trigger of an active run
- **THEN** the handler resolves `threadTs` from the message
- **AND** calls `handle.stop()` on the registered handle (if any)
- **AND** then proceeds with the existing restart-with-edited-text logic

#### Scenario: Requester's edit reaches the live run

- **WHEN** user `A`'s run is live and `A` edits one of their messages in the thread
- **THEN** the edit is pushed into `A`'s run

#### Scenario: Another user's edit is dropped for the live run

- **WHEN** user `A`'s run is live and user `B` edits one of their messages in the thread
- **THEN** the edit is NOT pushed into `A`'s run
- **AND** the edited text is read as thread context on the next turn

#### Scenario: autoRespond uses the registry

- **WHEN** an auto-respond rule matches a thread reply from the run's requester
- **AND** the registry contains a handle for that thread
- **THEN** the rule calls `handle.sendUpdate(text)` instead of dropping the message
- **AND** does NOT consult any prior `processingThreads` Set

#### Scenario: Worker cancellation uses the registry

- **WHEN** a worker run is cancelled (via `cancel_worker_run`, stop reaction, or inline stop emoji)
- **THEN** the cancellation calls `handle.stop(reason)` on the worker's `ClaudeRunHandle`
- **AND** does NOT consult `activeChange.abortController` (which no longer exists as a separate field)

### Requirement: Atomic Slot Claim

The "consult registry then spawn fresh" decision used by Slack handlers SHALL be atomic enough that two concurrent invocations cannot both spawn a fresh run for the same `(channelId, threadTs)`. The handler SHALL serialize the entire consult-then-`{sendUpdate | queue | spawn}` decision per `(channelId, threadTs)`, held at least until the freshly spawned run has registered its handle and released without waiting for the run to complete.

#### Scenario: Two concurrent triggers — one spawn, one sendUpdate

- **WHEN** two Slack handler invocations execute concurrently for the same `(channelId, threadTs)` with no existing run
- **THEN** at most one of them constructs a new `ClaudeRunHandle`
- **AND** the other invocation observes the registered handle on its lookup and calls `handle.sendUpdate(text)` when its author is that run's requester, or queues its text as its author's own turn otherwise, instead of constructing a second run

#### Scenario: Second trigger arrives during the first's async setup

- **WHEN** a first invocation for `(channelId, threadTs)` has consulted the registry (found it empty) but has not yet registered its run because it is still awaiting setup (session lookup, streamer start, option building)
- **AND** a second invocation for the same key arrives during that window
- **THEN** the second invocation does NOT observe an empty slot and spawn a parallel run
- **AND** it instead waits for the first invocation's decision and routes its text to the resulting run via `sendUpdate` when its author is that run's requester, or queues it otherwise (or falls through to a fresh spawn only after the first run has settled)
- **AND** at most one "thinking"/streamer surface is created for the thread
- **AND** atomicity does NOT depend on construction-time set-if-absent semantics, which the handler reaches only after awaited setup work (session lookup, delivery/streamer setup, Claude option building) that separates the registry consult from the slot claim

#### Scenario: Serialization is released once the spawned run registers

- **WHEN** an invocation spawns a fresh run for `(channelId, threadTs)` under the per-thread serialization (e.g. a per-thread lock)
- **THEN** the serialization is held until the run has registered its handle
- **AND** it is released without waiting for the run to complete

#### Scenario: SendUpdate races with handle settling

- **WHEN** a Slack handler observes a registered handle and invokes `handle.sendUpdate(text)`
- **AND** the handle settles (deregisters) concurrently
- **THEN** `sendUpdate` may resolve successfully (delivered to the SDK before settle) OR reject with "run already settled"
- **AND** if `sendUpdate` rejects, the handler spawns a fresh run for the now-empty slot

### Requirement: No Untracked Duplicate Runs

A freshly constructed run that cannot claim its `(channelId, threadTs)` slot because the slot is already occupied SHALL NOT proceed to execute as an untracked duplicate. The construction SHALL instead abort and the triggering message be routed per the scenario below, so every executing run stays registered and reachable by the stop pipeline.

#### Scenario: Slot already occupied at claim time

- **WHEN** a run attempts to register itself for `(channelId, threadTs)` and the slot is already held by another run
- **THEN** the attempting run does NOT continue executing untracked
- **AND** it aborts its construction, and its triggering message is routed to the owning run (via `sendUpdate`) when its author is that run's requester, queued as its author's own turn otherwise, or dropped through the normal fall-through path
- **AND** no orphaned streamer/"thinking" surface is left open for the aborted run

### Requirement: Slot Ownership Precedes Delivery Setup

A Slack handler invocation SHALL NOT create a streamer or perform fresh delivery setup for a thread until it owns the active-runs slot for that thread (or has decided to route its text into an existing run or queue it). This prevents a race-loser from posting a "thinking" indicator for a run that will never be the registered owner.

#### Scenario: Streamer is not started by a race-loser

- **WHEN** an invocation for `(channelId, threadTs)` determines (under per-thread serialization) that a run already exists or will be spawned by another invocation
- **THEN** it does NOT call `streamer.start()` for a new parallel run
- **AND** it routes its text to the owning run via `sendUpdate` when its author is that run's requester, or queues it otherwise

## ADDED Requirements

### Requirement: Run requester

Each registered run SHALL record its requester: the user who triggered the current turn, not the session's first user. A run spawned for user `B`'s turn in a thread that `A` started SHALL have `B` as its requester.

#### Scenario: Second user's turn in another user's thread

- **WHEN** user `A` started the thread's session and user `B`'s queued turn starts a run
- **THEN** that run's requester is `B`
- **AND** `B`'s next message during that run is pushed into it, while `A`'s is queued

### Requirement: Queued turns for other users

Messages from users other than a live run's requester SHALL wait in a per-thread queue holding one entry per author, in arrival order, capped at 10 authors. When the run ends or is cancelled, each entry SHALL start as a new turn whose requester is its author. A message past the cap SHALL NOT be queued; its author SHALL get an ephemeral busy notice.

#### Scenario: Another user posts mid-run

- **WHEN** user `A`'s run is live and user `B` posts in the thread
- **THEN** `B`'s message gets the configured queued-followup reaction
- **AND** after `A`'s run ends, `B`'s message is processed in a new turn whose requester is `B`

#### Scenario: Queue drains after a cancel

- **WHEN** user `A`'s run is live, user `B` posts, and `A`'s run is then stopped
- **THEN** `B`'s message still starts as `B`'s own turn once the stop settles

#### Scenario: Several authors queue

- **WHEN** users `B` then `C` post while `A`'s run is live
- **THEN** after `A`'s run ends, `B`'s turn starts before `C`'s, each as its own author

#### Scenario: Same author posts twice while queued

- **WHEN** user `B` posts twice while `A`'s run is live
- **THEN** both messages start together as one turn by `B`

#### Scenario: Queue is full

- **WHEN** 10 other authors are already queued for the thread and an 11th author posts
- **THEN** that message is not queued
- **AND** its author gets an ephemeral notice that the thread is busy
