# submit-response-deliver-to Specification

## Purpose

Define the `deliver_to` field structure, delivery semantics, and per-entry contracts for the `"optional-post-to"` submit_response mode, enabling runs with no bound channel to deliver to multiple explicit destinations.

## Requirements

### Requirement: deliver_to Field Shape

The `submit_response` tool's `"optional-post-to"` schema SHALL expose a `deliver_to` field: an array of destination entries, each with a REQUIRED `channel` (string, the explicit destination channel id), an optional `thread_ts` (string), and a REQUIRED `response` — the shared message-payload entity defined by the `shared-message-payload` capability. `response.blocks` SHALL be a non-empty array, and `response` SHALL NOT contain `skip_response`, a nested `deliver_to`, or `additional_messages`.

#### Scenario: Entry response payload fields

- **WHEN** an entry carries its `response`
- **THEN** the payload is `blocks` + optional `thread_replies` + optional `actions` + optional `suppress_unfurls` + optional `reactions`
- **AND** a nested `deliver_to` is excluded because there is no recursion

#### Scenario: Several top-level messages in one channel

- **WHEN** Claude needs multiple top-level messages in one channel
- **THEN** it expresses them as multiple `deliver_to` entries with the same `channel`, since `response` carries no `additional_messages`

#### Scenario: Entry requires an explicit channel

- **WHEN** Claude calls `submit_response({ deliver_to: [{ response: { blocks: [...] } }] })` (no `channel`)
- **THEN** Zod rejects the call for the missing required `channel`
- **AND** there is no bound channel to fall back to

#### Scenario: Entry posts top-level when thread_ts is absent

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [...] } }] })`
- **THEN** the message is posted top-level in `C1` (no `thread_ts`)

#### Scenario: Entry replies into a thread when thread_ts is set

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", thread_ts: "1700000000.000100", response: { blocks: [...] } }] })`
- **THEN** the message is posted as a reply under `1700000000.000100` in `C1`

#### Scenario: Entry with empty blocks is rejected

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [] } }] })`
- **THEN** validation rejects the call for the empty `response.blocks`

#### Scenario: Nested post_to inside an entry's actions is rejected

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [...], actions: [{ type: "post_to", channel: "C2", blocks: [...] }] } }] })`
- **THEN** validation rejects the nested `post_to` (same rule that forbids `post_to` nested inside other actions arrays — the no-nested-`post_to` rule)

### Requirement: Per-Entry Delivery Semantics

Each `deliver_to` entry SHALL be delivered immediately, in array order, through the SAME message-delivery routine used by the normal bound-channel primary (the `shared-message-payload` delivery), targeting the entry's `channel`/`thread_ts`, and SHALL NOT route through the staged-button `post_to` auto-execute path. If a Slack post fails for an entry, the routine SHALL surface the error and the run SHALL be recorded as an error.

#### Scenario: Entry delivers without an auto flag

- **WHEN** a `deliver_to` entry carries no `auto` flag
- **THEN** delivery SHALL NOT require an `auto` flag — a `deliver_to` entry is always delivered immediately

#### Scenario: Entry payload honored like a normal primary

- **WHEN** an entry's `response` carries nested `thread_replies` and `actions`
- **THEN** they are honored per entry exactly as they are for a normal primary
- **AND** `actions` are rendered as interactive buttons on the posted message (clicked later by users) — they are NOT auto-executed between entries

#### Scenario: Multiple entries to different channels each deliver

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [A] } }, { channel: "C2", response: { blocks: [B] } }] })`
- **THEN** message A is posted to `C1` and message B is posted to `C2`

#### Scenario: Multiple entries to the same channel post separate messages

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [A] } }, { channel: "C1", response: { blocks: [B] } }] })`
- **THEN** two separate top-level messages (A then B) are posted to `C1`

#### Scenario: Entry with thread_replies posts the parent then its replies

- **WHEN** an entry's `response` carries `thread_replies`
- **THEN** the entry's top-level message is posted first, and each `thread_replies` item is posted as a threaded reply under it

#### Scenario: deliver_to entries have no auto flag

- **GIVEN** a `deliver_to` entry `{ channel, thread_ts?, response }`
- **WHEN** the entry is delivered
- **THEN** delivery happens immediately with no `auto` field anywhere in the entry — `auto` is not part of the entry contract (unlike a `post_to` action, which gates auto-execute on `auto: true`)

#### Scenario: Slack post failure records the run as an error

- **GIVEN** a `deliver_to` entry whose `channel` Slack rejects (e.g. `channel_not_found`)
- **WHEN** the run delivers
- **THEN** the failure is surfaced and the run is recorded with an error status (NOT a silent success)

### Requirement: responseTs Recording for deliver_to Runs

A run that delivers via `deliver_to` SHALL be recorded with `status: "success"` and a `responseTs` equal to the Slack timestamp of the FIRST entry's posted message (its parent message — the top-level post, or the threaded reply when the first entry sets `thread_ts` — before any of that entry's own `thread_replies`). Cron status reporting (`executeDynamicJob`) SHALL read that `responseTs`.

#### Scenario: First entry's ts is the run responseTs

- **GIVEN** a channelless run delivering two `deliver_to` entries
- **WHEN** both entries post successfully
- **THEN** the run's `responseTs` is the ts of the first entry's message

### Requirement: Deliver-or-Skip-or-Error

In `"optional-post-to"` mode the handler SHALL resolve to exactly one of three outcomes — deliver, skip, or error — and SHALL NEVER silently succeed without delivering. A present deliverable SHALL always take precedence over the skip flag.

#### Scenario: Non-empty deliver_to delivers

- **WHEN** Claude calls `submit_response` with a non-empty `deliver_to` and no `skip_response`
- **THEN** the handler delivers and records success

#### Scenario: Skip with no deliverable

- **WHEN** Claude calls `submit_response` with `skip_response: true` and no or empty `deliver_to`
- **THEN** the handler records a skip

#### Scenario: deliver_to and skip_response together still delivers

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [...] } }], skip_response: true })`
- **THEN** the entry is delivered to `C1` and the run records success (`deliver_to` wins; the `skip_response` is ignored, not honored)
- **AND** the prompt tells Claude not to set both, but the handler does not drop the post if it does

#### Scenario: Neither field is a hard error

- **WHEN** Claude calls `submit_response({})` in `optional-post-to` mode
- **THEN** the handler returns an error (not a success, not a silent skip)
- **AND** the error is returned to Claude via `recordError`, instructing it to provide `deliver_to` or `skip_response`

#### Scenario: Empty deliver_to array with no skip is a hard error

- **WHEN** Claude calls `submit_response({ deliver_to: [] })`
- **THEN** the handler returns an error (an empty array delivers nothing and is not an explicit skip)

### Requirement: deliver_to Entry Thread Engagement

Each `deliver_to` entry SHALL accept an optional `attention_level` (`"off" | "low" | "medium" | "high" | "always"`, default `"off"`) and a **required** `creation_context` string. When `attention_level` is non-`"off"`, the handler SHALL, after the entry's message is delivered successfully, register an engaged thread session (per the `engaged-thread-registration` capability) for the destination, storing `creation_context` as its `creationContext`.

#### Scenario: Per-entry attention_level governs the destination thread

- **WHEN** a `deliver_to` entry carries `attention_level`
- **THEN** it is the attention level seeded onto the entry's destination thread
- **AND** it is distinct from the top-level `submit_response.attention_level`, which governs the CURRENT session's own thread; the per-entry field governs the explicit destination thread the entry posts into (the only one that matters for a channelless run, whose own session is synthetic)

#### Scenario: creation_context carries the post's provenance

- **WHEN** a `deliver_to` entry carries `creation_context`
- **THEN** it holds the provenance/background this message is being posted with: why it's being posted, facts to remember for later, and how to handle replies
- **AND** it is not shown to users
- **AND** it is stored as the seeded session's `creationContext` and surfaced to both the pre-analysis judge and the answer turn

#### Scenario: Off attention leaves creation_context unattached

- **WHEN** an entry's `attention_level` is absent or `"off"`
- **THEN** delivery seeds no session for the destination (fire-and-forget)
- **AND** `creation_context` — while still required at the schema level — has no seeded session to attach to

#### Scenario: Seeded session is keyed to the thread root

- **WHEN** an entry with a non-`"off"` `attention_level` is delivered successfully
- **THEN** the engaged session is keyed to the entry's `thread_ts` when present, otherwise to the posted message's timestamp (the new thread root)

#### Scenario: Origin derives from thread_ts

- **WHEN** the handler registers the engaged session
- **THEN** it derives the registration's `origin` from the same signal: `thread_ts` present → `"joined"` (the entry posts into a pre-existing thread), absent → `"opened"` (the posted message is the new root)
- **AND** per `engaged-thread-registration`, a `"joined"` seed clamps any non-`"off"` level to `"low"` — so `"high"`/`"always"` only take effect on threads the delivery itself opened

#### Scenario: Seeding failure does not affect the delivery result

- **WHEN** seeding the engaged session fails after a successful delivery
- **THEN** the failure is logged, not surfaced as a delivery error
- **AND** the delivery result reported to Claude is unchanged (seeding is best-effort and non-fatal)

#### Scenario: Missing root timestamp skips seeding

- **WHEN** the post succeeded but no root timestamp is available to key the session on (the Slack response carried no `ts` AND the entry had no `thread_ts`)
- **THEN** the handler skips seeding and logs it
- **AND** the delivery is reported as successful

#### Scenario: High attention on a top-level post seeds the posted root

- **WHEN** Claude delivers an entry with `attention_level: "high"`, a `creation_context`, and no `thread_ts`, and the post lands at ts `1700000000.000200`
- **THEN** an engaged session is seeded for `(C1, "1700000000.000200")` with the supplied `creationContext`

#### Scenario: Default omitted attention_level preserves fire-and-forget

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", creation_context: "…", response: { blocks: [...] } }] })`
- **THEN** the message is delivered
- **AND** no engaged thread session is seeded for `C1`

#### Scenario: High attention on a thread reply

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", thread_ts: "1700000000.000100", attention_level: "high", creation_context: "…", response: { blocks: [...] } }] })`
- **THEN** the reply is delivered under `1700000000.000100`
- **AND** an engaged session is seeded for `(C1, "1700000000.000100")` with `origin: "joined"`, therefore `attentionLevel: "low"`, and the supplied `creationContext`

#### Scenario: High attention on a top-level post seeds the posted root at high

- **WHEN** Claude delivers an entry with `attention_level: "high"`, a `creation_context`, and no `thread_ts`, and the post lands at ts `1700000000.000200`
- **THEN** an engaged session is seeded for `(C1, "1700000000.000200")` with `origin: "opened"`, `attentionLevel: "high"`, and the supplied `creationContext`

#### Scenario: Failed delivery seeds nothing

- **WHEN** the entry's delivery fails
- **THEN** no engaged session is seeded
- **AND** the delivery error is reported as before

#### Scenario: Missing creation_context is rejected at the schema

- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C1", response: { blocks: [...] } }] })` with no `creation_context`
- **THEN** schema validation fails and Claude retries with a `creation_context`
