## MODIFIED Requirements

### Requirement: Disengagement via Inline Stop Emoji

The system SHALL disengage a thread from auto-respond tracking when a message in the thread matches the inline stop-emoji detection rule (defined in `slack-message-trigger`: the text contains the configured stop emoji in colon or Unicode form, at any message length), with the same effect as the stop reaction (sets `attentionLevel = "off"`).

#### Scenario: Inline stop emoji in thread reply disengages the session

- **WHEN** a non-bot thread reply arrives in a thread with an existing Clack session
- **AND** the reply matches the inline stop-emoji detection rule (contains the configured stop emoji, regardless of message length)
- **THEN** the system sets `attentionLevel = "off"` on the session
- **AND** persists the session to disk
- **AND** does NOT run pre-analysis
- **AND** does NOT call `processMessage`

#### Scenario: Inline stop emoji in a thread without an active session

- **WHEN** a message matching the inline stop-emoji detection rule arrives in a thread that has no Clack session
- **THEN** the system takes no session-level action (nothing to disengage)
- **AND** the cancel-by-thread pipeline still runs to abort any in-flight work that may exist outside session tracking
- **AND** no error is raised

#### Scenario: Inline stop emoji on already-disengaged session is idempotent

- **WHEN** a message matching the inline stop-emoji detection rule arrives in a thread whose session already has `attentionLevel === "off"`
- **THEN** the disengagement step is a no-op
- **AND** the thread remains disengaged
- **AND** no error is raised

#### Scenario: Inline stop emoji and stop reaction produce identical disengagement

- **WHEN** either surface (reaction or inline match) fires for the same thread
- **THEN** `attentionLevel` is set to `"off"` via the same internal call path
- **AND** both paths log at info level with the sender/reactor's user label and thread link
