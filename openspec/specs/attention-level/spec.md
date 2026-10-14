# attention-level Specification

## Purpose
Per-conversation attention dial that controls Clack's engagement level for auto-respond tracking, allowing admins and users to tune thread responsiveness across four rungs plus off.

## Requirements

### Requirement: Attention Level Dial

The system SHALL store a per-conversation **attention level** on each session as the single source of truth for thread engagement, with the value space `"always" | "high" | "medium" | "low" | "off"`, persisted as `attentionLevel`. A session is engaged when its level is not `"off"`; the system SHALL expose this as a derivation `isEngaged(session) := (attentionLevel ?? "medium") !== "off"`. There SHALL be no separate `autoResponseActive` boolean.

#### Scenario: Level persisted on the session

- **WHEN** a session's attention level is set or changed
- **THEN** the new `attentionLevel` value is written to the session's `context.json`
- **AND** is retained across application restarts

#### Scenario: isEngaged derives from the dial

- **WHEN** any code needs to know whether a thread is being auto-followed
- **THEN** it checks `attentionLevel !== "off"` (via the `isEngaged` helper)
- **AND** does NOT consult any `autoResponseActive` field

#### Scenario: Off is the disengaged state

- **WHEN** a session has `attentionLevel === "off"`
- **THEN** thread replies are not evaluated for auto-respond (no pre-analysis, no Claude call)
- **AND** the thread is considered disengaged

### Requirement: Attention Level Read-Time Migration

The system SHALL map legacy sessions that have no `attentionLevel` field onto the dial at load time, with no boot migration. A session whose persisted `autoResponseActive` is `false` SHALL be read as `"off"`; any other absent-level session (including `autoResponseActive: true` or absent) SHALL be read as `"medium"`.

#### Scenario: Disengaged legacy session maps to off

- **WHEN** a session is loaded that has no `attentionLevel` and has `autoResponseActive === false`
- **THEN** its effective level is `"off"`
- **AND** the thread remains disengaged

#### Scenario: Engaged legacy session maps to medium

- **WHEN** a session is loaded that has no `attentionLevel` and `autoResponseActive` is `true` or absent
- **THEN** its effective level is `"medium"`
- **AND** subsequent thread replies are gated by the `"medium"` policy

#### Scenario: No boot migration required

- **WHEN** the application starts with existing on-disk sessions lacking `attentionLevel`
- **THEN** no numbered/blocking migration runs for this field
- **AND** the legacy `autoResponseActive` field is dropped the next time the session is persisted

### Requirement: Initial Attention Level Resolution

The system SHALL resolve a new session's initial attention level from its trigger source: a scheduled (plugin cron) trigger uses `CronJobSpec.attentionLevel` (default `"medium"`), an `autoRespond` (rule) trigger uses the matched rule's `attentionLevel` (default `"medium"`), and `mentions`, `directMessages`, and `reactions` triggers default to `"medium"`. No trigger source SHALL set an initial level of `"off"` — the settable range for sources is `always | high | medium | low`.

#### Scenario: Plugin cron seeds the level

- **WHEN** a scheduled cron job with `attentionLevel: "high"` creates a session
- **THEN** the session's initial `attentionLevel` is `"high"`

#### Scenario: Rule seeds the level

- **WHEN** an auto-respond rule with `attentionLevel: "low"` matches a top-level message and a session is created
- **THEN** the session's initial `attentionLevel` is `"low"`

#### Scenario: Default for direct triggers

- **WHEN** a session is created from a mention, DM, or reaction trigger
- **THEN** the session's initial `attentionLevel` is `"medium"`

#### Scenario: Source cannot seed off

- **WHEN** a trigger source omits `attentionLevel`
- **THEN** the resolved initial level is `"medium"`, never `"off"`

### Requirement: Always Level Short-Circuits Pre-Analysis

The system SHALL respond to every thread reply on an engaged session whose level is `"always"` WITHOUT invoking the pre-analysis classifier.

#### Scenario: Always responds without a classifier call

- **WHEN** a thread reply arrives on a session with `attentionLevel === "always"`
- **THEN** the system proceeds directly to `processMessage()`
- **AND** does NOT make a pre-analysis Claude call

#### Scenario: Always thread is not auto-disengaged by the gate

- **WHEN** a session has `attentionLevel === "always"`
- **THEN** the pre-analysis classifier is never consulted
- **AND** the thread can only become `"off"` via Claude setting `attention_level: "off"` or a hard disengage signal (stop reaction, inline stop emoji, `stop_tracking`)

### Requirement: Level-Only Auto-Disengage at Low

The system SHALL permit the cheap pre-analysis classifier to disengage a thread (set `attentionLevel = "off"`) ONLY when the session's level is `"low"`. At `"medium"` and `"high"` the classifier SHALL NOT be able to disengage the thread; it may only return respond/skip. Descent toward `"off"` from a higher rung SHALL be driven by Claude (via `submit_response.attention_level`) or by a hard disengage signal.

#### Scenario: Low-rung sign-off disengages

- **WHEN** a thread reply on a `"low"` session is classified `"stop"` (explicit sign-off / topic change)
- **THEN** the system sets `attentionLevel = "off"`
- **AND** persists the session
- **AND** does NOT call `processMessage()`

#### Scenario: Medium thread cannot be killed by the classifier

- **WHEN** a thread reply arrives on a `"medium"` session
- **THEN** the classifier is offered only respond/skip verdicts
- **AND** no classifier verdict sets the level to `"off"`

#### Scenario: High thread cannot be killed by the classifier

- **WHEN** a thread reply arrives on a `"high"` session
- **THEN** the classifier is offered only respond/skip verdicts
- **AND** no classifier verdict sets the level to `"off"`

### Requirement: Channel-Engagement Gate Caps Always to High

When deciding whether a brand-new top-level message that matched an auto-respond rule should start a conversation (no session exists yet), the system SHALL apply the rule's attention level as the classifier policy, EXCEPT that a level of `"always"` SHALL be capped to `"high"` so the classifier still runs. This prevents an unfiltered channel-wide `"always"` rule from responding to every message.

#### Scenario: Always rule still runs pre-analysis on initial engagement

- **WHEN** a top-level message matches an `"always"` rule and no session exists
- **THEN** the system runs pre-analysis using the `"high"` policy
- **AND** starts a session only if the verdict is `"respond"`

#### Scenario: Other levels apply directly on initial engagement

- **WHEN** a top-level message matches a rule whose level is `"low"`, `"medium"`, or `"high"`
- **THEN** the initial channel-engagement pre-analysis uses that level's policy unchanged

### Requirement: Re-Engagement Level By Surface

The system SHALL re-engage a disengaged session (`attentionLevel === "off"`) at a level determined by the re-engaging surface: an @mention SHALL re-engage it at `"low"`, and only for a turn that produced an answer (see the mention lifecycle requirement below); a change-thread action button click SHALL re-engage it at `"medium"`.

#### Scenario: Mention re-engages an off thread

- **WHEN** a user @mentions Clack in a thread whose session has `attentionLevel === "off"` and the turn answers
- **THEN** the session's `attentionLevel` is `"low"` once the turn completes
- **AND** the session is persisted
- **AND** normal mention processing proceeds (the mention itself is answered)

#### Scenario: Mention after an explicit stop does not restore chatty tracking

- **GIVEN** a thread was disengaged via the stop reaction or inline stop emoji
- **WHEN** another user @mentions Clack in that thread
- **THEN** the mention is answered and the session re-engages at `"low"`
- **AND** the thread resumes tracking at the most selective rung, where direct address and clear follow-ups still get responses
- **AND** subsequent messages not directed at Clack (side chatter) are skipped by the low-rung pre-analysis gate
- **AND** the passing @mention does not blanket-resurrect the thread someone explicitly stopped

#### Scenario: Button click re-engages an off thread to medium

- **WHEN** a user clicks a change-thread action button on a session with `attentionLevel === "off"`
- **THEN** the session's `attentionLevel` is set to `"medium"`
- **AND** the session is persisted
- **AND** the click is treated as an unambiguous "work here" signal in a thread the user owns

### Requirement: submit_response Attention Level Control

The `submit_response` tool SHALL accept an optional `attention_level` parameter that overwrites the session's attention level for subsequent turns. Its value space SHALL be the full ladder `always | high | medium | low | off` in tracking-capable contexts; `"off"` IS the disengage action. The current session level SHALL be surfaced to Claude in the delivery-context prompt so it can make relative adjustments. There SHALL be no separate `disengage` boolean.

#### Scenario: Claude raises the level

- **WHEN** Claude calls `submit_response` with `attention_level: "high"`
- **THEN** the session's `attentionLevel` is set to `"high"` after successful delivery
- **AND** the value is persisted

#### Scenario: Claude disengages via off

- **WHEN** Claude calls `submit_response` with `attention_level: "off"`
- **THEN** the session's `attentionLevel` is set to `"off"` (disengaged)
- **AND** the value is persisted
- **AND** this is the canonical replacement for the former `disengage: true`

#### Scenario: off omitted where tracking has no meaning

- **WHEN** the session's trigger type is `directMessages`, `reactions`, or `scheduled`
- **THEN** the `attention_level` parameter's value set excludes `"off"` (or the parameter is omitted where tuning has no effect)
- **AND** disengagement is not offered for that trigger

#### Scenario: Current level shown to Claude

- **WHEN** the delivery-context prompt is built for a tracking-capable session
- **THEN** the prompt states the session's current attention level
- **AND** explains that Claude may raise it, lower it, or set `"off"` to disengage

#### Scenario: Level not changed on failed delivery

- **WHEN** Claude supplies `attention_level` on the normal response path
- **AND** the deliver callback fails
- **THEN** the session's `attentionLevel` is NOT changed

### Requirement: Attention Level Exposure Across Tool and SDK Surfaces

The system SHALL expose the attention dial for both read and write wherever a trigger source can carry it. Write surfaces accept the settable range `always | high | medium | low` (and a clearing form where the field is optional); read surfaces return the persisted value (or null/absent when unset).

#### Scenario: Auto-respond rule tools

- **WHEN** an admin calls `add_auto_respond_rule` or `update_auto_respond_rule`
- **THEN** an optional `attentionLevel` argument writes the rule's level (empty string clears on update)
- **AND** `list_auto_respond_rules` returns each rule's `attentionLevel` when set

#### Scenario: Scheduled-message tools

- **WHEN** a user calls `create_scheduled_message` or `update_scheduled_message`
- **THEN** an optional `attentionLevel` argument writes the job's level (empty string clears on update)
- **AND** `list_scheduled_messages` and `get_scheduled_message` return the job's `attentionLevel`

#### Scenario: Plugin SDK thread conversation

- **WHEN** a plugin calls `sdk.startThreadConversation` with an `attentionLevel`
- **THEN** the created session is seeded with that level
- **AND** omitting it defaults the session to `"medium"`

#### Scenario: Trivia Tell-me-more uses high attention

- **WHEN** a player clicks the trivia "Tell me more" button
- **THEN** the follow-up thread conversation is started with `attentionLevel: "high"`
- **AND** Clack eagerly follows the player's subsequent questions in that thread

### Requirement: Attention Level Is Described By Its Real Scope

Every surface that describes the attention dial to a human or to Claude SHALL describe it as governing **thread follow-up** — how Clack treats replies in a thread it is engaged with — and SHALL NOT describe it as governing how eagerly Clack responds in general. Where the levels are enumerated for selection, `"always"` SHALL be presented as the **unfiltered** option rather than the most attentive one.

#### Scenario: Trigger without pre-analysis ignores the level

- **GIVEN** a matched auto-respond rule without `preAnalysisContext`
- **WHEN** its triggering message arrives
- **THEN** the rule fires on it unconditionally and the rule's `attentionLevel` is not consulted there

#### Scenario: Trigger with pre-analysis is always screened

- **GIVEN** a matched auto-respond rule with `preAnalysisContext`
- **WHEN** its triggering message arrives
- **THEN** the pre-analysis classifier screens it and the level only tunes that classifier's lean, with `"always"` capped to `"high"` (see "Channel-Engagement Gate Caps Always to High")
- **AND** `"always"` never lets the triggering message bypass the screen

#### Scenario: Level governs thread replies after seeding

- **WHEN** a rule seeds a session
- **THEN** the level is read when seeding the session, after which it governs thread replies
- **AND** `"always"` does not make Clack answer the trigger any more reliably than `"high"`; it removes the filter on subsequent thread chatter, so describing it as the eager or most reliable rung is misleading

#### Scenario: Home Tab option text describes follow-up behaviour

- **WHEN** an admin opens the auto-respond rule modal and reads the attention-level options
- **THEN** each option's text describes what Clack does with thread replies at that level
- **AND** `"always"` is presented as replying to every message with no filtering
- **AND** no option text implies that a higher level makes Clack answer the rule's triggering message more reliably

#### Scenario: Rule tool descriptions describe follow-up behaviour

- **WHEN** Claude reads the `attentionLevel` parameter description on `add_auto_respond_rule` or `update_auto_respond_rule`
- **THEN** the description states that the level seeds the session's thread follow-up behaviour
- **AND** states that the level decides nothing about the rule's triggering message beyond tuning the pre-analysis screen's lean when the rule has pre-analysis context (with `"always"` treated as `"high"` there)

#### Scenario: Scheduled-message tool descriptions describe follow-up behaviour

- **WHEN** Claude reads the `attentionLevel` parameter description on `create_scheduled_message` or `update_scheduled_message`
- **THEN** the description scopes the dial to following the thread the scheduled post creates when someone replies
- **AND** `"always"` is described as replying to every reply with no relevance check

#### Scenario: Surfaces agree

- **WHEN** the dial is described in the Home Tab, the auto-respond rule tools, and the scheduled-message tools
- **THEN** all describe the same scope, so an admin reading any of them reaches the same understanding

### Requirement: Mention Re-Engagement Is Settled By The Turn's Outcome

A mention on a disengaged thread SHALL raise the session to `"low"` BEFORE its turn runs, so that a reply arriving while the turn is still in flight is evaluated by the thread auto-respond gate instead of being dropped as disengaged. Once the turn completes the system SHALL settle that lift by the turn's outcome. A thread already engaged when the mention arrives SHALL be left untouched.

#### Scenario: An answered mention turn keeps the lift

- **GIVEN** a disengaged thread lifted to `"low"` for a mention turn
- **WHEN** the turn produces an answer
- **THEN** the session stays at `"low"`

#### Scenario: The lift is applied before the turn starts

- **GIVEN** a thread whose session has `attentionLevel === "off"`
- **WHEN** a user @mentions Clack in it
- **THEN** the session is set to `"low"` before message processing is invoked
- **AND** a reply arriving mid-turn is evaluated by the low-rung gate rather than dropped

#### Scenario: A skipped mention turn restores the stop

- **GIVEN** a disengaged thread lifted to `"low"` for a mention turn
- **WHEN** the turn completes with `skip_response`, producing no answer
- **THEN** the session is returned to `"off"`, restoring the stop

#### Scenario: A failed or cancelled mention turn restores the stop

- **GIVEN** a disengaged thread lifted to `"low"` for a mention turn
- **WHEN** the turn fails or is cancelled, producing no answer
- **THEN** the session is returned to `"off"`, restoring the stop

#### Scenario: Claude's own level survives the settle

- **GIVEN** a disengaged thread lifted to `"low"` for a mention turn
- **WHEN** the turn completes having set `attention_level: "high"`
- **THEN** that value wins: the settle step makes no further change and the session's level is `"high"`
- **AND** the system does not settle the lift for any `attention_level` Claude set itself this turn (including `"off"`), since the delivery layer has already persisted Claude's choice

#### Scenario: An already-engaged thread is neither lifted nor settled

- **GIVEN** a thread whose session has a non-`"off"` attention level
- **WHEN** a user @mentions Clack in it
- **THEN** no attention-level write occurs on either side of the turn: no lift is applied and no settle runs
