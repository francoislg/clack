# Spec Delta

## MODIFIED Requirements

### Requirement: Conversation-stats query tool

The system SHALL provide a read-only MCP query tool `get_conversation_stats` that aggregates Clack's persisted session history into a single bundle of high-level statistics. The tool SHALL be registered on the core group `clack:history`, be available to all roles once that group is loaded, and MUST NOT perform any write.

#### Scenario: Tool is available to every role

- **WHEN** any user (member, dev, admin, or owner) triggers a session that has loaded `clack:history` (attached through `attach_integration("clack:history")`, pre-attached, or resumed)
- **THEN** `get_conversation_stats` is present in the tool set and callable without a role gate

#### Scenario: Returns a single aggregate bundle

- **WHEN** Claude calls `get_conversation_stats` with no arguments
- **THEN** the tool scans every `data/sessions/*/context.json` and returns one bundle containing the core, temporal, engagement, personality, content-lite, tools, and emoji stat families

#### Scenario: No sessions on disk

- **WHEN** the sessions directory is empty or missing
- **THEN** the tool returns a well-formed bundle with zero counts and empty leaderboards rather than erroring

#### Scenario: Tools absent until the group loads

- **WHEN** a turn has not loaded `clack:history`
- **THEN** `get_conversation_stats` is not in the turn's tool list
- **AND** after `attach_integration("clack:history")` it is
