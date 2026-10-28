## MODIFIED Requirements

### Requirement: Anchor Session Continuation

The system SHALL route a `respond` verdict as a continuation of the anchor session (`sessionIds[0]`): the turn resumes the session's SDK conversation and uses trigger type `"channelReply"`. Delivery SHALL be bound to the channel of the triggering message, whatever channel the anchor session records (a channelless cron session included), and the thread session that delivery seeds SHALL join the rule's ledger.

#### Scenario: Top-level delivery
- **WHEN** a channel continuation turn delivers a `post_top_level` response
- **THEN** it posts top-level in the channel
- **AND** per the existing follow-up-session mechanism, it seeds a thread session for replies under the new post, which joins the rule's ledger

#### Scenario: Default delivery threads under the user's message
- **WHEN** a channel continuation turn uses the default delivery
- **THEN** the response threads under the user's message
- **AND** the newly seeded thread session joins the rule's ledger

#### Scenario: Channelless anchor delivers to the triggering channel
- **GIVEN** a channel conversation whose anchor session is a channelless cron session (seeded by a `deliver_to` entry)
- **WHEN** a top-level reply in that channel gets a `respond` verdict
- **THEN** the turn's `submit_response` delivers to that channel with the default delivery and `post_top_level` available
- **AND** the turn is not offered `deliver_to`

#### Scenario: Anchor administrator instructions are not replayed
- **GIVEN** an anchor session that carries its own administrator instructions (for a cron anchor, the cron prompt)
- **WHEN** a channel continuation turn runs on it
- **THEN** the turn's prompt does not include those administrator instructions
- **AND** it includes the channel-conversation prompt (placement guidance, creation context, ledger hint)

#### Scenario: Suppression is turn-scoped
- **GIVEN** a cron anchor session on which a channel continuation turn has run
- **WHEN** the anchor's next non-`channelReply` turn runs (its next scheduled fire)
- **THEN** that turn's prompt includes the anchor's own administrator instructions unchanged

#### Scenario: Conversation memory persists
- **WHEN** a user replies top-level and the judge returns `respond`
- **THEN** the responding turn resumes the anchor session's `sdkSessionId` so Claude retains the conversation's prior context

#### Scenario: Trigger type recorded
- **WHEN** a channel continuation turn runs
- **THEN** the session records the turn with trigger type `"channelReply"`

#### Scenario: Tool availability follows the anchor session
- **WHEN** a channel continuation turn runs
- **THEN** its toolbelt and action gating are identical to a thread-reply follow-up turn on the same anchor session (no new tool surface is granted or removed by the `channelReply` trigger itself)

#### Scenario: SDK resume failure falls back gracefully
- **WHEN** the anchor session's SDK conversation cannot be resumed (e.g. expired or missing `sdkSessionId`)
- **THEN** the turn proceeds via the existing session-resume fallback (fresh SDK conversation seeded from the session record and channel context)
- **AND** the user's message is still answered rather than silently dropped

### Requirement: Per-Turn Placement and Thread Handoff

The responding turn SHALL deliver either top-level in the channel or as a threaded reply under the triggering message, and no other placement in that channel. A threaded reply SHALL create a normal thread-keyed session owned by the existing thread-engagement system, seeded with the rule's `creationContext`, and prompt guidance SHALL steer quick conversational beats top-level and substantive follow-ups, or replies addressed to one participant, into threads.

#### Scenario: Thread handoff
- **WHEN** Claude answers a channel follow-up in a thread
- **THEN** subsequent replies in that thread are governed by the thread session's `attentionLevel` and the existing thread auto-respond path
- **AND** the channel's ephemeral rule continues to govern only top-level messages

#### Scenario: Handoff seed carries the rule's creation context
- **GIVEN** a channel conversation rule with a `creationContext` whose anchor session carries different administrator instructions
- **WHEN** a channel continuation turn's default delivery seeds the thread session under the user's message
- **THEN** that thread session's creation context is the rule's `creationContext`
- **AND** the anchor session's administrator instructions are not copied onto it

#### Scenario: Same-channel threaded post_to is refused
- **WHEN** a channel continuation turn's `submit_response` carries a `post_to` action targeting the turn's channel with a `thread_ts` (Clack's original post or any other thread)
- **THEN** `submit_response` is refused with an error naming the two allowed placements
- **AND** nothing is posted

#### Scenario: Cross-channel post_to stays allowed
- **WHEN** a channel continuation turn's `submit_response` carries a `post_to` action targeting a different channel, with or without `thread_ts`
- **THEN** the action is accepted as on any other turn

### Requirement: Channel Attention Reframe

On `channelReply` turns, the system SHALL let Claude set the ephemeral rule's attention level via `submit_response.channel_attention_level` (`"high" | "medium" | "low" | "off"`), acting on the rule of the triggering message's channel. `"off"` SHALL delete the rule. Omitting the field SHALL leave the rule's current (possibly ratcheted) level untouched. The field SHALL be distinct from `attention_level`, which continues to govern the session's thread dial.

#### Scenario: Reframe raises attention mid-conversation
- **WHEN** a channel continuation turn submits with `channel_attention_level: "high"`
- **THEN** the ephemeral rule's `attentionLevel` becomes `high`

#### Scenario: Off stops following
- **WHEN** a channel continuation turn submits with `channel_attention_level: "off"`
- **THEN** the ephemeral rule is deleted and Clack stops following the channel conversation

#### Scenario: Reframe on a channelless anchor
- **GIVEN** a channel conversation whose anchor session is a channelless cron session
- **WHEN** a channel continuation turn submits with `channel_attention_level: "low"`
- **THEN** the rule of the channel the reply was posted in becomes `low`
