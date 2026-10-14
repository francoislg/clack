## RENAMED Requirements

- FROM: `### Requirement: Re-Engagement Resets To Medium`
- TO: `### Requirement: Re-Engagement Level By Surface`

## MODIFIED Requirements

### Requirement: Re-Engagement Level By Surface

The system SHALL re-engage a disengaged session (`attentionLevel === "off"`) at a level determined by the re-engaging surface:

- **@mention** → `"low"`, and only for a turn that produced an answer (see the mention lifecycle requirement below). The thread resumes tracking at the most selective rung, where direct address and clear follow-ups still respond but side chatter does not. A passing @mention therefore never blanket-resurrects a thread someone explicitly stopped.
- **Change-thread action button click** → `"medium"`. Clicking a workflow button is an unambiguous "work here" signal in a thread the user owns.

#### Scenario: Mention re-engages an off thread

- **WHEN** a user @mentions Clack in a thread whose session has `attentionLevel === "off"` and the turn answers
- **THEN** the session's `attentionLevel` is `"low"` once the turn completes
- **AND** the session is persisted
- **AND** normal mention processing proceeds (the mention itself is answered)

#### Scenario: Mention after an explicit stop does not restore chatty tracking

- **GIVEN** a thread was disengaged via the stop reaction or inline stop emoji
- **WHEN** another user @mentions Clack in that thread
- **THEN** the mention is answered and the session re-engages at `"low"`
- **AND** subsequent messages not directed at Clack are skipped by the low-rung pre-analysis gate

#### Scenario: Button click re-engages an off thread to medium

- **WHEN** a user clicks a change-thread action button on a session with `attentionLevel === "off"`
- **THEN** the session's `attentionLevel` is set to `"medium"`
- **AND** the session is persisted

## ADDED Requirements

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
