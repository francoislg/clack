# split-investigations Specification

## Purpose

Enable autonomous investigation sessions that follow multiple threads and compose findings into a central location (channel or DM), with configurable emoji-trigger entry points and lifecycle management tools.

## Requirements

### Requirement: Feature gating and configuration

The system SHALL gate the entire split-investigations feature behind a top-level `config.investigations` block (`{ enabled: boolean, emoji?: string }`, fail-fast zod, `emoji` defaulting to `"mag"`). When the block is absent or `enabled` is `false`, the feature SHALL be fully inert: no reaction handler registered, no investigation tools in any tool schema, no followed-thread event routing, and no manifest scope additions.

#### Scenario: Emoji comes from the investigations block

- **WHEN** the investigate emoji is resolved
- **THEN** it is read from `config.investigations.emoji`, not from `config.reactions`

#### Scenario: Disabled feature is observably absent

- **WHEN** `config.investigations` is absent or `enabled: false`
- **THEN** reacting with the investigate emoji does nothing
- **AND** `start_investigation` / `follow_thread` / `unfollow_thread` / `list_followed_threads` / `close_investigation` are not present in any tool schema
- **AND** the generated manifest is byte-identical to one generated without the feature

#### Scenario: Invalid config fails boot

- **WHEN** `config.investigations` is present but malformed (e.g. `enabled` not a boolean)
- **THEN** boot fails with a formatted zod error naming the field

### Requirement: Investigations state file

The system SHALL persist the investigations channel and the open-investigations index in `data/state/investigations.json` (`{ channel: string | null, open: Record<"<channel>:<threadTs>", OpenInvestigation> }`), parsed with a graceful zod reader: on mismatch it SHALL log and return the default (`{ channel: null, open: {} }`), never wiping real state. All mutations SHALL flow through a single writer module that persists to disk and then updates the in-memory index.

#### Scenario: Missing or corrupt state file

- **WHEN** the state file is absent or fails to parse
- **THEN** the system operates with `channel: null` and an empty index
- **AND** the on-disk file is not overwritten until the next legitimate write

#### Scenario: Index survives restart

- **WHEN** an investigation is open and the process restarts
- **THEN** the index is reloaded from disk and followed-thread events for it are routed again

### Requirement: Investigate reaction entry point

When the feature is enabled, the system SHALL register a `reaction_added` handler filtering on the configured investigate emoji. Reacting on a message SHALL resolve the message's thread and invoke the shared bootstrap with the investigations-channel surface. When the reacted thread is already followed by an open investigation, the system SHALL NOT create a second investigation and SHALL send the reactor an ephemeral link to the existing one.

#### Scenario: Ephemerals are reserved for refusal cases

- **WHEN** the reaction entry point sends the reactor an ephemeral
- **THEN** it is for the duplicate, unconfigured, cycle, not-in-channel, or resolve-failure case
- **AND** a **successful** start posts no ephemeral confirmation to the reactor

#### Scenario: Reaction starts an investigation

- **WHEN** a user reacts with the investigate emoji on a message and an investigations channel is configured
- **THEN** an investigation is bootstrapped in the investigations channel following the reacted thread

#### Scenario: Successful start posts no confirmation ephemeral

- **WHEN** an investigate reaction successfully bootstraps an investigation
- **THEN** the reactor receives no ephemeral confirmation message

#### Scenario: Duplicate reaction links existing investigation

- **WHEN** a user reacts with the investigate emoji on a thread already followed by an open investigation
- **THEN** no new investigation is created
- **AND** the reactor receives an ephemeral message linking the existing investigation thread

### Requirement: Conversational entry points

The system SHALL expose a `start_investigation` tool (all roles, query mode, enabled-gated) on the core group `clack:investigations`, in a turn's tool list once that group is loaded, accepting a surface (`"channel" | "dm"`), an optional thread reference (defaulting to the current thread), and an optional subject. Claude SHALL use it when a user asks to investigate on the side or to continue the conversation in the investigations channel or in DM.

#### Scenario: Fast return with the main-thread permalink

- **WHEN** `start_investigation` runs
- **THEN** it returns promptly after the bootstrap's fast stage and does not block on the first investigation round
- **AND** it returns the main-thread permalink so Claude can answer with a link

#### Scenario: Requester is the current turn's speaker

- **WHEN** `start_investigation` passes a requester to the bootstrap
- **THEN** the requester is the current turn's speaker (per the requester-identity capability), not the session creator

#### Scenario: Origin thread always gets a visible acknowledgment

- **WHEN** a relocation succeeds
- **THEN** the origin thread receives Claude's response naming the investigation surface with its permalink

#### Scenario: DM relocation follows the origin in follow mode by default

- **WHEN** a relocation to DM names no follow mode
- **THEN** the origin thread is followed in `follow` mode

#### Scenario: Investigate on the side

- **WHEN** a user in a thread asks Clack to investigate on the side and the channel surface is available
- **THEN** Claude loads `clack:investigations` if it is not loaded and calls `start_investigation` with the current thread
- **AND** replies in the origin thread with the investigation link

#### Scenario: Tool returns before the first round completes

- **WHEN** Claude calls `start_investigation` and the bootstrap's fast stage succeeds
- **THEN** the tool result (with the permalink) is available without waiting for the first investigation round
- **AND** the calling turn retains budget to acknowledge in the origin thread

#### Scenario: Requester is the current speaker on a reused thread

- **WHEN** user B triggers `start_investigation` in a thread whose session was created by user A
- **THEN** the investigation's requester — parent-message attribution, `startedBy`, `addedBy`, session ownership, and the breadcrumb-preference lookup — is user B

#### Scenario: Continue in DM

- **WHEN** a user asks to continue the conversation in DM
- **THEN** an investigation is bootstrapped with a DM surface for the requester
- **AND** the origin thread is added to `followedThreads` with mode `follow`
- **AND** Claude replies in the origin thread acknowledging the move to DM

#### Scenario: DM surface needs no configured channel

- **WHEN** no investigations channel is configured and a user asks to continue in DM
- **THEN** the DM bootstrap proceeds normally

#### Scenario: Tools absent until the group loads

- **WHEN** the feature is enabled and a turn has not loaded `clack:investigations` (attached through `attach_integration("clack:investigations")`, pre-attached, or resumed)
- **THEN** `start_investigation`, `follow_thread`, `unfollow_thread`, `list_followed_threads` and `close_investigation` are not in the turn's tool list
- **AND** the investigate reaction still starts an investigation, since it calls the bootstrap without any tool

### Requirement: Surface-agnostic bootstrap

All entry points SHALL funnel into one bootstrap that: (1) resolves the main surface — the configured investigations channel or a DM with the requester; (2) posts the main-surface parent message and creates a persisted session whose `followedThreads` contains the origin thread; (3) launches a first investigation round over the full origin-thread history **detached**; (4) decides on a breadcrumb. Beyond any breadcrumb, the system SHALL NOT post to followed threads.

#### Scenario: Parent message rendering

- **WHEN** the bootstrap posts the main-surface parent message
- **THEN** it is rendered via `t()`, attributing the requester per the "Requester attribution on the main-surface parent" requirement

#### Scenario: Callers are never blocked on the first round

- **WHEN** a caller (tool handler or reaction handler) invokes the bootstrap
- **THEN** the bootstrap returns once stages (1)–(2) and the breadcrumb decision complete, without awaiting the round, so the caller is never blocked on a nested Claude query
- **AND** a detached-round failure is logged and does not affect the bootstrap result

#### Scenario: Breadcrumb shape and preference

- **WHEN** the bootstrap posts a breadcrumb
- **THEN** it is a single reply in the origin thread linking the main surface, rendered via `t()`
- **AND** it is posted ONLY when the requester's breadcrumb-visibility preference (see the user-preferences capability) is "explicit"; when it is "silent" (the default) no breadcrumb is posted

#### Scenario: Immediate first round

- **WHEN** an investigation is bootstrapped
- **THEN** a first round is launched without waiting for further activity
- **AND** it has access to the full history of the origin thread
- **AND** its findings are posted to the main thread once it completes (after the bootstrap has returned)

#### Scenario: Bootstrap returns without awaiting the first round

- **WHEN** an investigation is bootstrapped from any entry point
- **THEN** the bootstrap returns its result (status, sessionId, permalink) after the parent post, session creation, and breadcrumb decision
- **AND** the caller is not blocked on the first round's nested Claude query

#### Scenario: Detached first-round failure does not fail the bootstrap

- **WHEN** the detached first round throws after the bootstrap returned
- **THEN** the failure is logged
- **AND** the investigation session, index entry, and parent message remain intact

#### Scenario: Breadcrumb posted only when explicit

- **WHEN** the bootstrap completes and the requester's breadcrumb-visibility preference is "explicit"
- **THEN** exactly one breadcrumb reply exists in the origin thread
- **AND** no subsequent investigation activity posts to the origin thread

#### Scenario: Silent start posts no breadcrumb

- **WHEN** the bootstrap completes and the requester's breadcrumb-visibility preference is "silent" (the default)
- **THEN** no breadcrumb reply is posted in the origin thread
- **AND** no subsequent investigation activity posts to the origin thread

### Requirement: Bootstrap requires origin membership and never joins

The system SHALL NEVER join a channel on its own: no code path SHALL call `conversations.join`. Before bootstrap stage (2), whichever main surface was requested (`channel` or `dm`), the bootstrap SHALL confirm via `conversations.info` that the bot is a member of the origin conversation (`is_member`), or that the origin is a DM/MPIM (`is_im`/`is_mpim`).

#### Scenario: Refusal creates nothing

- **WHEN** the bot is not a member, or membership cannot be confirmed (the lookup throws, fails, or returns an unexpected shape)
- **THEN** the bootstrap returns a `not_in_channel` status without posting the parent message, creating a session, indexing the investigation, or posting a breadcrumb
- **AND** each entry point tells the requester that the bot cannot proceed because it is not in that channel and must be invited first

#### Scenario: Origin channel the bot is already in

- **WHEN** the origin thread is in a channel where `conversations.info` reports `is_member: true`
- **THEN** the bootstrap proceeds and the followed thread uses the requested mode

#### Scenario: DM/MPIM origin

- **WHEN** the origin is a DM or MPIM (`is_im`/`is_mpim`)
- **THEN** the bootstrap proceeds and the followed thread uses the requested mode

#### Scenario: Existing investigation of a thread the bot can no longer see

- **WHEN** an open investigation already follows the origin thread AND `conversations.info` reports `is_member: false` for its channel
- **THEN** the bootstrap returns `duplicate` with the existing investigation's link, not `not_in_channel`

#### Scenario: Channel the bot is not in

- **WHEN** the origin is a channel where `conversations.info` reports `is_member: false`, for either main surface
- **THEN** the bootstrap returns `not_in_channel`
- **AND** `conversations.join` is not called
- **AND** no parent message, session, investigation index entry, or breadcrumb is created

#### Scenario: Membership cannot be confirmed

- **WHEN** `conversations.info` throws, resolves with `ok: false`, or returns an unexpected shape for the origin
- **THEN** the bootstrap returns `not_in_channel` and `conversations.join` is not called

#### Scenario: DM relocation from a channel the bot is not in

- **WHEN** `start_investigation` is called with `surface: "dm"` and the origin thread is in a channel where `conversations.info` reports `is_member: false`
- **THEN** the bootstrap returns `not_in_channel` and no DM parent message or session is created

#### Scenario: Reaction requester is told

- **WHEN** the reaction entry point receives a `not_in_channel` result
- **THEN** the reactor receives an ephemeral message, rendered via `t()`, saying the bot is not in that channel and must be invited first

#### Scenario: start_investigation requester is told

- **WHEN** `start_investigation` receives a `not_in_channel` result
- **THEN** the tool returns an English error result saying the bot is not in that channel and must be invited first

### Requirement: Requester attribution on the main-surface parent

The main-surface parent message SHALL name the investigation's requester in the form `🔎 {requester} requested an investigation of: {link}`. The rendering of `{requester}` SHALL follow the requester's "investigation requester-tag" preference (see the user-preferences capability): OFF (the default) renders a plain-text display name (`@Name`) that does NOT trigger a Slack notification; ON renders a real `<@userId>` mention that pings them.

#### Scenario: Display-name resolution reuses the user cache

- **WHEN** the requester is rendered as a plain-text display name
- **THEN** the name comes from the existing user-cache helper, which always yields a non-empty string
- **AND** it falls back to username, then the user ID, when no display name is available

#### Scenario: Tag preference off renders a non-pinging name

- **WHEN** the requester's investigation requester-tag preference is OFF and an investigation is bootstrapped
- **THEN** the parent message reads `🔎 @<displayName> requested an investigation of: {link}` as plain text
- **AND** the requester is not pinged

#### Scenario: Tag preference on renders a real mention

- **WHEN** the requester's investigation requester-tag preference is ON and an investigation is bootstrapped
- **THEN** the parent message reads `🔎 <@userId> requested an investigation of: {link}`
- **AND** the requester receives a Slack mention notification

#### Scenario: Attribution applies to both surfaces

- **WHEN** an investigation is bootstrapped on either the channel or DM surface
- **THEN** the parent message uses the requester-attributed form for that surface

### Requirement: Owner escalation when unconfigured

When the feature is enabled but no investigations channel is set, an investigate reaction SHALL trigger a DM to the workspace owner stating that investigate mode was used without a configured channel, linking the Home Tab Investigations section; the reactor SHALL receive an ephemeral notice. On the conversational path, `start_investigation` with `surface: "channel"` and no channel configured SHALL NOT bootstrap.

#### Scenario: Reaction with no channel configured

- **WHEN** a user reacts with the investigate emoji and `channel` is null in state
- **THEN** the owner receives a DM naming the reactor and linking the Home Tab section
- **AND** no investigation is created
- **AND** the reactor receives an ephemeral notice

#### Scenario: Conversational channel request with no channel configured

- **WHEN** Claude calls `start_investigation` with `surface: "channel"` and `channel` is null in state
- **THEN** the tool returns a result carrying an explicit `channelNotConfigured` signal and no investigation is created
- **AND** Claude tells the requester directly that the channel is not configured
- **AND** the owner receives the same unconfigured DM

### Requirement: Followed threads and modes

An open investigation SHALL support following multiple threads, each with mode `follow` or `followAndInteract`, a `lastInjectedTs` cursor, and a `pendingCount`. In `followAndInteract`, a `respond` classifier verdict SHALL drive an investigation round. In `follow`, no classifier and no Claude invocation SHALL occur — the message SHALL only increment `pendingCount`, surfaced the next time the main session runs for any other reason.

#### Scenario: followAndInteract runs a subject-keyed classifier

- **WHEN** a new human side-thread message arrives in a `followAndInteract` thread
- **THEN** a single-turn pre-analysis classifier keyed to the investigation subject runs (verdicts `respond | skip`, no cap or debounce)
- **AND** it examines the new message against the investigation subject and returns `respond` when it carries new information worth a round, or `skip` when it is noise/off-topic

#### Scenario: followAndInteract fires a round

- **WHEN** a human posts new information in a `followAndInteract` thread and the classifier returns `respond`
- **THEN** a round runs on the main session with the drained delta injected
- **AND** the round's output is posted to the main thread only

#### Scenario: followAndInteract skip

- **WHEN** the classifier returns `skip`
- **THEN** no Claude round runs
- **AND** the message remains undrained (picked up by the next round)

#### Scenario: follow mode is purely piggyback

- **WHEN** messages arrive in a `follow`-mode thread
- **THEN** only `pendingCount` is updated, with no classifier or Claude call
- **AND** the next main-session round (triggered by anything else) surfaces the pending count and drained content

### Requirement: Event routing and coexistence

When the feature is enabled, the message-event pipeline SHALL match incoming messages against the open-investigations index by `(channel, threadTs)` in O(1) and tee matching events to the follow pipeline. This routing SHALL NOT suppress, reorder, or replace existing handling — auto-respond, mentions, and every other consumer of the event SHALL behave exactly as without the feature. Bot messages SHALL never count as deltas.

#### Scenario: Bot message identification

- **WHEN** a followed-thread event has a present `bot_id` or `subtype: "bot_message"` (including Clack's own breadcrumb)
- **THEN** it is a bot message and never counts as a delta

#### Scenario: Followed thread that is also auto-respond engaged

- **WHEN** a message arrives in a thread that is both followed and auto-respond engaged
- **THEN** the auto-respond path evaluates and replies in the side thread as today
- **AND** the follow pipeline independently processes the same event for the investigation

#### Scenario: Bot messages ignored

- **WHEN** Clack posts in a followed thread (e.g. via auto-respond)
- **THEN** the follow pipeline ignores the event (no classifier, no pendingCount change)

### Requirement: Lossless cursors — drain on round

Every investigation round, regardless of trigger, SHALL first drain each followed thread's messages newer than its `lastInjectedTs` via `conversations.replies`, inject them (attributed and timestamped) into the round's context, and advance the cursors only for content actually injected. Events are triggers only; content acquisition is always the drain.

#### Scenario: Boot reconciliation pass

- **WHEN** the process boots
- **THEN** a delayed reconciliation pass, fired after `cron.catchUp.delayMinutes` (matching the cron catch-up delay), sweeps open investigations once and runs the classifier for any `followAndInteract` thread with undrained messages
- **AND** failures are isolated per investigation

#### Scenario: Messages during downtime are not lost

- **WHEN** messages arrive in a followed thread while the process is down
- **THEN** the next round (or the boot reconciliation pass, for `followAndInteract`) drains and injects them
- **AND** no side-thread message is ever permanently skipped

#### Scenario: Rapid messages batch into one round

- **WHEN** several side-thread messages arrive while a round is in flight
- **THEN** the in-flight round's drain picks up those visible before its fetch and the remainder is drained by the next round
- **AND** no additional concurrent round is started for the same investigation

### Requirement: Lifecycle tools

The system SHALL expose `follow_thread`, `unfollow_thread`, `list_followed_threads`, and `close_investigation` (all roles, enabled-gated) on the core group `clack:investigations`, in a turn's tool list once that group is loaded. `follow_thread` SHALL add a thread to the current investigation with a mode. `close_investigation` SHALL remove the investigation from the open index, immediately stopping event routing; the session and its history remain on disk.

#### Scenario: Following an additional thread

- **WHEN** Claude calls `follow_thread` with a new thread and mode during an investigation
- **THEN** the thread is added to `followedThreads` with `lastInjectedTs` at `0` so the next round drains its full history
- **AND** its content becomes available to subsequent rounds

#### Scenario: Duplicate thread rejected

- **WHEN** `follow_thread` targets a thread already in `followedThreads` for this investigation
- **THEN** the tool returns an error naming the thread as already followed
- **AND** no duplicate entry is created

#### Scenario: Cycle guard

- **WHEN** `follow_thread` targets a thread inside the investigations channel
- **THEN** the tool returns an error and no follow is added

#### Scenario: Following a thread in a DM or MPIM

- **WHEN** `follow_thread` targets a thread where `conversations.info` reports `is_im` or `is_mpim`
- **THEN** the thread is added without a membership refusal, since DMs and MPIMs count as joined

#### Scenario: Thread in a channel the bot is not in

- **WHEN** `follow_thread` targets a thread in a channel where `conversations.info` reports `is_member: false`, or the lookup fails so membership cannot be confirmed
- **THEN** the tool returns an English error result saying the bot is not in that channel and must be invited first
- **AND** no follow is added and `conversations.join` is not called

#### Scenario: Closing an investigation

- **WHEN** `close_investigation` is called (or the Home Tab Close button is used)
- **THEN** the entry is removed from the open index and persisted
- **AND** subsequent events in its followed threads are not routed to the follow pipeline

### Requirement: Origin disengagement on current-thread relocation

When `start_investigation` relocates the CURRENT thread — no thread reference given, or the reference equals the calling session's channel and thread — and the bootstrap succeeds, the system SHALL set the calling session's attention level to `off` so Clack stops auto-responding in the origin thread. Relocating a DIFFERENT thread SHALL NOT change the calling session's attention level.

#### Scenario: Origin stays a followed read-only source

- **WHEN** the origin session's attention level changes, to any level
- **THEN** the origin thread remains a followed read-only source for the investigation

#### Scenario: Re-engagement follows the attention-level rules

- **WHEN** a disengaged origin thread is re-engaged
- **THEN** the existing attention-level rules apply (e.g. an @mention re-engages)

#### Scenario: Relocating the current thread disengages it

- **WHEN** a user in an engaged thread asks Clack to take the investigation elsewhere and `start_investigation` succeeds for that same thread
- **THEN** the calling session's attention level is set to `off`
- **AND** subsequent passive messages in the origin thread trigger no auto-respond

#### Scenario: Followed source keeps feeding the investigation after disengage

- **WHEN** the origin session is disengaged by relocation and a new message lands in the origin thread
- **THEN** the message still reaches the investigation via the followed-thread tee

#### Scenario: Investigating a different thread does not disengage the current one

- **WHEN** a user asks Clack to investigate a different thread (an explicit `thread_ref` not equal to the current session's thread)
- **THEN** the calling session's attention level is unchanged

#### Scenario: Failed bootstrap leaves attention unchanged

- **WHEN** `start_investigation` targets the current thread but the bootstrap does not return ok (unconfigured channel, duplicate, cycle, or DM failure)
- **THEN** the calling session's attention level is unchanged

### Requirement: Followed-thread write guard

The system SHALL enforce the followed-threads-are-inputs rule structurally, not only by prompt. `submit_response` validation SHALL reject any `post_to` action — automatic (`auto: true`) or staged as a button — whose target `(channel, thread_ts)` matches a followed thread of the current session, with an error naming followed threads as read-only sources. The ONLY exception SHALL be a `user_requested: true` field on the `post_to` action.

#### Scenario: user_requested is documented as explicit-request only

- **WHEN** the `user_requested` field is documented to Claude
- **THEN** it is settable exclusively when the requester explicitly asked, in the investigation thread, to post back to the source thread

#### Scenario: Blocked set comes from the live session

- **WHEN** the guard evaluates a `post_to` target
- **THEN** it reads the blocked-thread set from the live session's `followedThreads`, so threads followed mid-session are covered

#### Scenario: Delivery context agrees with validation

- **WHEN** the investigation delivery context is built
- **THEN** it carries no guidance that invites posting back to source threads
- **AND** its read-only directive states the explicit-request exception so prompt and validation agree

#### Scenario: Auto post to a followed thread is rejected

- **WHEN** an investigation session's `submit_response` includes a `post_to` with `auto: true` targeting a followed thread and no `user_requested` marker
- **THEN** validation fails with an error naming the followed-thread read-only rule
- **AND** nothing is posted to the followed thread

#### Scenario: Staged share button to a followed thread is rejected

- **WHEN** an investigation session's `submit_response` stages a non-auto `post_to` button targeting a followed thread and no `user_requested` marker
- **THEN** validation fails the same way
- **AND** no share button for that target is rendered

#### Scenario: Explicit user request permits the share

- **WHEN** the requester explicitly asks, in the investigation thread, to post findings back to the source thread AND Claude includes `user_requested: true` on the `post_to`
- **THEN** the post is permitted

#### Scenario: Origin channel outside the followed thread is not blocked

- **WHEN** a `post_to` targets the followed thread's channel without a `thread_ts`, or a different thread in that channel
- **THEN** the guard does not reject it

#### Scenario: Thread followed mid-session is covered

- **WHEN** `follow_thread` adds a new followed thread and a later `submit_response` targets it with `post_to`
- **THEN** the guard rejects it like any bootstrap-time followed thread
