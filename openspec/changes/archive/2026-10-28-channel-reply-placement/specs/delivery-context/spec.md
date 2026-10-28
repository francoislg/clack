## ADDED Requirements

### Requirement: Channel Reply Delivery Context

For every `channelReply` turn, including one that resumes an existing session, the system SHALL describe a distinct delivery-context mode: the user posted top-level in the channel, Clack is continuing a conversation its own top-level post started, and the answer goes either top-level or in a thread under the user's message.

#### Scenario: Channel reply mode on a resumed session
- **WHEN** a `channelReply` turn resumes an existing anchor session
- **THEN** the delivery context names the channel-conversation mode and the triggering channel
- **AND** it gives the placement guidance: quick beat top-level with `post_top_level: true`, substantive follow-up or reply addressed to one participant threaded under the user's message

#### Scenario: Anchor session's own creation context still renders
- **GIVEN** a `post_to`-seeded anchor session that carries its own `creationContext`
- **WHEN** a `channelReply` turn runs on it
- **THEN** the turn's prompt includes the anchor session's own `creationContext`
- **AND** it does not include the anchor session's administrator instructions

#### Scenario: Channelless anchor still shows the channel
- **GIVEN** a `channelReply` turn whose anchor session is a channelless cron session
- **WHEN** the delivery context is built
- **THEN** it names the triggering channel, not the channelless sentinel
- **AND** it does not describe the channelless `deliver_to` mode

#### Scenario: No thread under the original post
- **WHEN** the delivery context is built for a `channelReply` turn
- **THEN** it states that a thread under Clack's original post, or any other existing thread in the channel, is not an available placement

#### Scenario: Creation context and ledger hint
- **WHEN** the channel conversation rule has a `creationContext` and more than one linked session
- **THEN** the turn's prompt includes the `creationContext` and the hint that linked sessions are retrievable with `find_sessions`
