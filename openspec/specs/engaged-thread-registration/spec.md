# engaged-thread-registration Specification

## Purpose

Enable plugins and Claude-authored code to seed engaged sessions for specific threads, allowing human replies in those threads to be answered with custom follow-up context without requiring a prior Q&A session.

## Requirements

### Requirement: Engaged-Thread Registration Primitive

The system SHALL expose a core helper that seeds a discoverable, engaged session for a destination `(channel, threadRoot)` so that human replies in that thread are picked up by the existing thread auto-respond path. The helper SHALL accept an `attentionLevel` (`"off" | "low" | "medium" | "high" | "always"`), a **required** `origin` (`"opened" | "joined"`), an optional `creationContext` string, and an optional `deliveryMode` (`"streamer" | "invisible"`).

#### Scenario: Off level registers nothing

- **WHEN** the helper is called with `attentionLevel: "off"` for `(C1, "1700000000.000100")`
- **THEN** no session is written
- **AND** `findSessionByThread("C1", "1700000000.000100")` still returns `null`

#### Scenario: Off is the default and has no effect

- **WHEN** the helper is called without an `attentionLevel`
- **THEN** the level is `"off"` and the helper registers nothing and has no effect, preserving fire-and-forget behavior, regardless of `origin`

#### Scenario: Origin declares opened or joined

- **WHEN** a caller passes `origin`
- **THEN** `"opened"` declares a thread the bot itself opened — the thread root is the bot's own just-posted message, or the thread exists only as a conversation a human initiated toward the bot
- **AND** `"joined"` declares an existing thread the bot inserted itself into

#### Scenario: Callers derive origin from the delivery shape

- **WHEN** a caller seeds a thread for a delivery
- **THEN** a delivery carrying an explicit destination `thread_ts` targets a pre-existing thread and passes `"joined"`
- **AND** a delivery whose posted message becomes the thread root passes `"opened"`
- **AND** plugin-facing surfaces that cannot derive it (e.g., the SDK's `engageThread`) require the caller to declare it explicitly

#### Scenario: Joined-thread clamp applies to seeding only

- **WHEN** `origin` is `"joined"` and the requested `attentionLevel` is non-`"off"`
- **THEN** the helper clamps it to `"low"` before seeding, so `"high"` and `"always"` are only seedable onto threads the bot opened
- **AND** later adjustments via `submit_response.attention_level` on the live session are not constrained by the clamp

#### Scenario: Seeded session shape

- **WHEN** the helper is called with a non-`"off"` `attentionLevel` for `(channel, threadRoot)`
- **THEN** it creates a `SessionContext` whose `channelId` equals the destination channel and whose `threadTs` equals `threadRoot`, with `attentionLevel` set to the (possibly clamped) level, a dedicated `creationContext` field set to the supplied `creationContext` (when provided), and `deliveryMode` set to the supplied mode (when provided; absent reads as `"streamer"`)
- **AND** the seeded session carries no prior messages; it exists solely so `findSessionByThread(channel, threadRoot)` resolves and `isEngaged` returns true

#### Scenario: Origin is not persisted

- **WHEN** the helper seeds a session
- **THEN** `origin` is not persisted on the session — it is a seed-time input only

#### Scenario: creationContext is its own session field

- **WHEN** the helper seeds a session with a `creationContext`
- **THEN** the `creationContext` is stored as its OWN first-class session field — NOT folded into the catch-all `additionalSystemPrompt`
- **AND** both the pre-analysis judge and the answer turn can read it distinctly

#### Scenario: creationContext persists through a graceful schema

- **WHEN** a session is persisted and read back
- **THEN** `creationContext` is an optional string, read by a graceful (permissive) schema
- **AND** its absence is legal and never wipes surrounding session state

#### Scenario: Seeded session uses a synthetic userId

- **WHEN** the helper seeds a session
- **THEN** the session's `userId` is a synthetic placeholder that never gates a human
- **AND** a human reply's turn resolves the role from the reply author

#### Scenario: Non-off level seeds a discoverable engaged session

- **WHEN** the helper is called with `attentionLevel: "high"`, `origin: "opened"`, and `creationContext: "…"` for `(C1, "1700000000.000100")`
- **THEN** a session is written with `channelId: "C1"`, `threadTs: "1700000000.000100"`, `attentionLevel: "high"`, and `creationContext: "…"`
- **AND** `findSessionByThread("C1", "1700000000.000100")` resolves to that session
- **AND** `isEngaged` returns true for it

#### Scenario: Non-off level on an opened thread seeds a discoverable engaged session

- **WHEN** the helper is called with `attentionLevel: "high"`, `origin: "opened"`, and `creationContext: "…"` for `(C1, "1700000000.000100")`
- **THEN** a session is written with `channelId: "C1"`, `threadTs: "1700000000.000100"`, `attentionLevel: "high"`, and `creationContext: "…"`
- **AND** `findSessionByThread("C1", "1700000000.000100")` resolves to that session
- **AND** `isEngaged` returns true for it

#### Scenario: High attention on a joined thread is clamped to low

- **WHEN** the helper is called with `attentionLevel: "high"` and `origin: "joined"` for `(C1, T)`
- **THEN** the seeded session is written with `attentionLevel: "low"`
- **AND** the downgrade is logged at info level

#### Scenario: Always attention on a joined thread is clamped to low

- **WHEN** the helper is called with `attentionLevel: "always"` and `origin: "joined"`
- **THEN** the seeded session is written with `attentionLevel: "low"`

#### Scenario: Low attention on a joined thread seeds unchanged

- **WHEN** the helper is called with `attentionLevel: "low"` and `origin: "joined"`
- **THEN** the seeded session is written with `attentionLevel: "low"`
- **AND** no downgrade is logged

#### Scenario: Off on a joined thread stays a no-op

- **WHEN** the helper is called with `attentionLevel: "off"` and `origin: "joined"`
- **THEN** no session is written

#### Scenario: deliveryMode rides onto the seeded session

- **WHEN** the helper is called with `attentionLevel: "high"`, `origin: "opened"`, and `deliveryMode: "invisible"` for `(C1, T)`
- **THEN** the seeded session is written with `deliveryMode: "invisible"`
- **AND** a later human reply in the thread runs with the streamer suppressed

#### Scenario: Omitted deliveryMode defaults to streamer

- **WHEN** the helper is called with `attentionLevel: "high"`, `origin: "opened"`, and no `deliveryMode`
- **THEN** the seeded session carries no explicit `deliveryMode` and its replies stream normally

#### Scenario: Human reply in an engaged thread is answered

- **GIVEN** a thread `(C1, T)` was seeded with `attentionLevel: "high"` (origin `"opened"`) and a `creationContext`
- **WHEN** a human posts a reply under `T` in `C1`
- **THEN** the thread auto-respond path resolves the seeded session (instead of bailing for "no session")
- **AND** the answer turn includes the `creationContext` as additional system-prompt guidance

#### Scenario: Existing session is not clobbered

- **GIVEN** a real Q&A session already owns `(C1, T)`
- **WHEN** the helper is called for `(C1, T)` with any `origin`
- **THEN** the existing session is left intact (no overwrite, no clamp applied to its level)

### Requirement: creationContext Reaches The Judge And The Answer Turn

When a human reply engages a seeded thread session, the system SHALL surface the session's `creationContext` in BOTH the pre-analysis judge and the answer turn.

#### Scenario: creationContext shapes the reply

- **GIVEN** a seeded session with `creationContext: "Only answer clarifications while the question is pending."`
- **WHEN** a human reply triggers the answer turn
- **THEN** that guidance is present in the prompt for the turn
- **AND** it is injected into the answer turn's prompt as a labeled block, the same way an auto-respond rule's guidance is injected

#### Scenario: creationContext reaches the judge

- **GIVEN** a seeded session with a `creationContext` and a non-`"off"` attention level below `"always"`
- **WHEN** a human reply triggers the thread-reply pre-analysis gate
- **THEN** the classifier call receives the `creationContext` as part of its context (additional classifier context, per the `auto-respond-pre-analysis` capability)
- **AND** the gate thereby understands why the conversation exists when deciding whether to respond
