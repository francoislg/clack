# thread-delivery-mode Specification

## Purpose

Persist a per-thread delivery mode so that engaged sessions can suppress the live streaming UX (thinking / tool-progress card) and deliver replies directly. This lets casual or low-stakes threads run silently while work threads keep the streamer, switchable mid-conversation.
## Requirements
### Requirement: Per-Thread Delivery Mode

The system SHALL persist a per-thread delivery mode on `SessionContext` named `deliveryMode`, with values `"streamer"` and `"invisible"`; an absent value SHALL read as `"streamer"`. The mode SHALL govern ONLY whether a live progress surface (thinking / tool-progress card) is shown for the turn; the landing target (in-thread vs. top-level) SHALL be derived from session/turn context independently of `deliveryMode`.

#### Scenario: Invisible thread suppresses the streamer on a reply but stays in-thread

- **GIVEN** an engaged session for `(C1, T)` with `deliveryMode: "invisible"`
- **WHEN** a human posts a reply under `T` that passes the auto-respond gate
- **THEN** the silent delivery handler is selected (no live card is opened)
- **AND** the reply is delivered into thread `T` (posted with `thread_ts: T`), with no live thinking / tool-progress card

#### Scenario: Streamer thread is unchanged

- **GIVEN** an engaged session for `(C1, T)` with `deliveryMode` absent or `"streamer"`
- **WHEN** a human reply triggers an answer turn
- **THEN** the streaming handler is selected and shows the live `SlackStreamer` card, exactly as before
- **AND** the reply lands in thread `T`

#### Scenario: New non-engaged sessions default to streamer

- **WHEN** a fresh mention or DM creates a session with no `deliveryMode`
- **THEN** the streaming handler is selected (default `"streamer"` behavior is preserved)

### Requirement: Central Delivery Handler Selection Per Turn

At the start of every turn that resolves an existing session, the system SHALL select the turn's initial delivery handler from the session's `deliveryMode`, at one central point so every path reusing an engaged session (thread auto-respond, and any future engaged-session reuse) honors the mode without per-call-site wiring. A trigger that already requests `silentThinking` (e.g. cron) SHALL select the silent handler regardless of `deliveryMode`.

#### Scenario: Mode maps to a handler

- **WHEN** a turn resolves an existing session
- **THEN** `"invisible"` selects the silent handler (no live thinking / tool-progress card)
- **AND** `"streamer"` (or absent) selects the streaming handler (the live `SlackStreamer` card)

#### Scenario: silentThinking trigger overrides the mode

- **GIVEN** a session with `deliveryMode` absent or `"streamer"`
- **WHEN** a trigger that requests `silentThinking` (e.g. cron) resolves it
- **THEN** the silent handler is selected

### Requirement: Seeding Delivery Mode On Engagement

The `post_to` action and each `deliver_to` entry SHALL accept an optional `default_delivery_mode` field (`"streamer" | "invisible"`), sitting beside `attention_level`. When a non-`off` attention level seeds an engaged session on the destination thread, the system SHALL also seed `deliveryMode` from `default_delivery_mode` (when provided) onto that session.

When `default_delivery_mode` is omitted, the seeded session SHALL carry no explicit mode (reads as `"streamer"`).

#### Scenario: deliver_to seeds an invisible thread

- **GIVEN** a channelless run delivering one `deliver_to` entry with `attention_level: "high"` and `default_delivery_mode: "invisible"`
- **WHEN** the entry posts and seeds the destination thread's engaged session
- **THEN** that session is written with `deliveryMode: "invisible"`
- **AND** a later human reply in the thread runs silently

#### Scenario: post_to seeds an invisible thread

- **GIVEN** an auto-executed `post_to` action with `attention_level: "high"` and `default_delivery_mode: "invisible"`
- **WHEN** the cross-post seeds the destination thread's engaged session
- **THEN** that session is written with `deliveryMode: "invisible"`

#### Scenario: Omitted mode seeds nothing

- **GIVEN** a `deliver_to` entry with `attention_level: "high"` and no `default_delivery_mode`
- **THEN** the seeded session has no explicit `deliveryMode` and its replies stream normally

### Requirement: Switching Delivery Mode Mid-Conversation

The `submit_response` tool SHALL expose a top-level `default_delivery_mode` field (`"streamer" | "invisible"`) wherever the `attention_level` dial is available (engaged-thread contexts: mentions, reactions, auto-respond, thread-reply). When present, the system SHALL persist it as the resolved session's `deliveryMode`, taking effect on the **next** turn for that thread, not the current one.

#### Scenario: Casual thread switched to streamer for work (next turn)

- **GIVEN** an engaged session with `deliveryMode: "invisible"`
- **WHEN** Claude answers a reply and sets `default_delivery_mode: "streamer"` on its `submit_response`
- **THEN** the session is updated to `deliveryMode: "streamer"`
- **AND** that answer turn was still delivered silently (the field did not retroactively show a card), because the current turn's initial handler is selected before Claude runs
- **AND** the next reply in the thread shows the live streamer card

#### Scenario: Failed delivery persists no mode change

- **WHEN** Claude sets `default_delivery_mode` on its `submit_response` and delivery fails
- **THEN** the session's `deliveryMode` is not changed
- **AND** the change is persisted on a successful turn and on a skipped turn (mirroring `attention_level`)

#### Scenario: Coexists with switch_delivery_context

- **WHEN** the delivery mode needs to change within the current turn
- **THEN** same-turn (in-flight) switching is provided separately by the `switch_delivery_context` tool (see the `switch-delivery-context-tool` capability)
- **AND** the `submit_response` field persists only, while the tool both switches now and persists

#### Scenario: Switch on a skip turn

- **GIVEN** an engaged session with `deliveryMode: "streamer"`
- **WHEN** Claude declines with `skip_response: true` and sets `default_delivery_mode: "invisible"`
- **THEN** the session is updated to `deliveryMode: "invisible"` and the next reply runs silently

### Requirement: Casual-Talk Defaults To Invisible

The casual-talk cron prompt SHALL instruct Claude to set `default_delivery_mode: "invisible"` on its single `deliver_to` entry, so casual chatter threads are delivered without the streamer on both the opener (already silent via cron) and every seeded follow-up. This SHALL require no new configuration; it is the default behavior of the casual-talk plugin.

#### Scenario: Casual chatter follow-ups are silent

- **GIVEN** the casual-talk cron fires and posts an opener with `attention_level: "high"` and `default_delivery_mode: "invisible"`
- **WHEN** a human replies to the casual message
- **THEN** Clack's reply is delivered with no live thinking / tool-progress card

