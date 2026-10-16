## ADDED Requirements

### Requirement: Reaction sessions stay with the reactor

A session created by a reaction SHALL be resumed by a thread lookup only for its owner. A turn by any other user in the origin thread (thread reply, @mention, or another reaction) SHALL run as if the thread had no session, and the session it creates SHALL NOT replace the reaction session in the thread index.

#### Scenario: Another user mentions the bot in the origin thread

- **WHEN** user `A` reacted to a message and user `B` then @mentions the bot in that thread
- **THEN** `B`'s turn starts a new session with `B` as its owner
- **AND** it does not see `A`'s reaction session's messages
- **AND** `A`'s change and DM actions still resolve `A`'s reaction session from the origin thread

#### Scenario: Another user reacts in the same thread

- **WHEN** user `A` reacted in a thread and user `B` reacts to a message in the same thread
- **THEN** `B`'s answer comes from a new session, not `A`'s

#### Scenario: Another user's mention leaves a stopped reaction session alone

- **WHEN** user `A`'s reaction session in a thread is disengaged and user `B` @mentions the bot there
- **THEN** `A`'s session keeps its attention level

#### Scenario: Non-reaction threads stay shared

- **WHEN** user `A`'s mention session in a thread is disengaged and user `B` @mentions the bot there
- **THEN** the stop lifts for `B`'s turn on that session

#### Scenario: Owner continues their reaction session

- **WHEN** user `A` reacted to a message and `A` later @mentions the bot in that thread
- **THEN** `A`'s turn resumes `A`'s reaction session
