# shared-message-payload Specification

## Purpose

Define a single reusable message-payload entity schema that represents "a Slack message Claude can deliver," used across all delivery surfaces (primary bound-channel, post_to actions, deliver_to entries) to eliminate per-surface duplication.

## Requirements

### Requirement: Shared Message-Payload Entity

The system SHALL define ONE message-payload entity describing "a Slack message Claude can deliver," referenced by the normal bound-channel primary, each `post_to` action, and each `deliver_to` entry's `response` rather than duplicated per surface. Its fields SHALL be `blocks` (REQUIRED, non-empty array) and the optional `thread_replies`, `actions`, `suppress_unfurls`, and `reactions`; it SHALL NOT include routing/terminator fields.

#### Scenario: Payload field meanings

- **WHEN** a message-payload is delivered
- **THEN** `blocks` is its Block Kit content, `thread_replies` are threaded replies posted under the message, and `actions` are interactive actions/buttons attached to it
- **AND** `suppress_unfurls` disables link/image previews for the message, and `reactions` are emoji reactions added to it

#### Scenario: One definition reused by all delivery surfaces

- **WHEN** the message-content shape is needed by the primary, a `post_to` action, or a `deliver_to` entry
- **THEN** all three reference the same payload definition (no per-surface re-declaration of `blocks` / `thread_replies` / `actions` / `suppress_unfurls` / `reactions`)

#### Scenario: Payload excludes routing fields

- **WHEN** the shared payload schema is assembled
- **THEN** it does NOT contain `channel`, `thread_ts`, `skip_response`, or `deliver_to`
- **AND** it does NOT contain `additional_messages`; these routing/terminator fields belong to the surface that wraps the payload

### Requirement: Shared Per-Channel Delivery Routine

The system SHALL provide ONE per-channel delivery routine that delivers a message-payload to a given `(channel, thread_ts?)`, reused (rather than duplicated) by `post_to` actions and `deliver_to` entries, and that returns the posted message's Slack timestamp. If the Slack API call fails, the routine SHALL surface the error to its caller rather than returning silently.

#### Scenario: Routine posts the full payload

- **WHEN** the routine delivers a payload
- **THEN** it posts the payload's `blocks` (honoring `suppress_unfurls`)
- **AND** it adds the payload's `reactions` and posts its `thread_replies` under the message

#### Scenario: Delivery routine surfaces Slack failures

- **WHEN** the underlying Slack post fails (e.g. `channel_not_found`)
- **THEN** the routine surfaces the error to its caller instead of returning a success/empty ts
- **AND** the caller can record the run as an error

#### Scenario: post_to and deliver_to share the delivery code path

- **WHEN** a `post_to` action and a `deliver_to` entry are each delivered
- **THEN** both go through the same per-channel delivery routine (only the target `channel`/`thread_ts` differs)

#### Scenario: Delivery routine returns the posted ts

- **WHEN** the routine delivers a payload to a channel
- **THEN** it returns the Slack `ts` of the posted top-level message

### Requirement: Interactive Primary Uses a Separate Streamer Adapter

The interactive bound-channel primary SHALL be delivered through a SEPARATE streamer-based adapter, NOT the shared per-channel delivery routine, so the primary shares only the message-payload ENTITY (schema/type), not the delivery routine. Channelless runs have no primary; their sole delivery surface SHALL be `deliver_to`, which uses the shared routine.

#### Scenario: Primary replaces the thinking card in place

- **WHEN** the interactive bound-channel primary is delivered
- **THEN** the streamer replaces the in-thread "thinking…" card via an in-place `chat.update`
- **AND** the shared routine is not used, because `chat.postMessage` cannot reproduce this without orphaning the card and losing `postTopLevel` / follow-up-session / notification behavior

#### Scenario: Channelless run delivers only through deliver_to

- **GIVEN** a channelless run
- **WHEN** it delivers its output
- **THEN** there is no primary, and each `deliver_to` entry goes through the shared per-channel delivery routine
