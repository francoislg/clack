# Spec Delta

## MODIFIED Requirements

### Requirement: Indicator Covers The Whole Turn

The system SHALL keep the agent session `processing` from the start of a turn on a covered surface until the turn ends, whether it answers, skips, errors or is stopped, and SHALL then set it `active`. The indicator SHALL stay on while the task card is open.

#### Scenario: Indicator alone before the first visible tool
- **WHEN** a thread turn's task card has not committed (fewer than `minToolCalls` visible tools so far, within `openAfterSeconds`)
- **THEN** the agent session is `processing` and no task card is posted

#### Scenario: Indicator stays while the card streams
- **WHEN** the task card commits and opens
- **THEN** the agent session stays `processing` until the turn ends

#### Scenario: Turn end returns to active
- **WHEN** the turn delivers an answer, calls `skip_response`, errors, or is stopped
- **THEN** the agent session is set to `active`

## ADDED Requirements

### Requirement: Indicator Is The Only Sign Of Work Before The Card

On a covered surface, the indicator SHALL be the turn's only sign of work until the task card commits per `deferred-progress-surface`, button continuations included. No immediate "Acknowledged, working on it…" card SHALL be posted.

#### Scenario: Mention answered before the card commits
- **WHEN** an @mention turn answers before its task card commits
- **THEN** no task card or acknowledgement is posted, only the indicator and then the answer

#### Scenario: Retry on a covered surface waits for the commit predicate
- **WHEN** a Retry button turn runs in a `threadReply` or `mentions` session
- **THEN** its task card opens only when the commit predicate is met

## REMOVED Requirements

### Requirement: Indicator Replaces The Acknowledgement Card

**Reason**: No surface posts an immediate acknowledgement card any more, so there is no covered-versus-uncovered distinction to state. Replaced by "Indicator Is The Only Sign Of Work Before The Card".
**Migration**: None.
