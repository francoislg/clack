# Spec Delta

## MODIFIED Requirements

### Requirement: Best-Effort Live Status And Title

The system MAY provide live status via the agent session working indicator (the `agent-session-status` capability, `agents.sessions.setStatus`) and the thread title via the typed `assistant.threads.setTitle` Web API method. These calls are **best-effort**: a failure SHALL never fail or delay the DM turn. Channel-context tracking (`assistantCurrentChannelId`) is NOT provided under agent mode.

#### Scenario: Status calls come from the agent handlers
- **WHEN** live status or a thread title is set in agent mode
- **THEN** the title call is driven from the agent event handlers rather than Bolt's `Assistant` middleware and uses `assistant.threads.setTitle`
- **AND** the status is the agent session working indicator, held for the DM turn like any other covered thread surface
- **AND** no `assistant.threads.setStatus` call is made

#### Scenario: Probe uses the resolved thread root
- **WHEN** a DM turn sets its status or title
- **THEN** the thread root it uses is resolved as `thread_ts || message ts`

#### Scenario: Status failure never breaks the turn
- **WHEN** a DM turn is being processed and a status or `setTitle` call fails
- **THEN** the turn still completes and the answer is delivered
- **AND** the failure is logged at debug and processing continues

#### Scenario: No channel-context tracking in agent mode
- **WHEN** a DM session runs under `dmType: "agent"`
- **THEN** `assistantCurrentChannelId` is never written for that session and simply stays unset
- **AND** this is because `assistant_thread_context_changed` has no confirmed agent_view equivalent
