## MODIFIED Requirements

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
