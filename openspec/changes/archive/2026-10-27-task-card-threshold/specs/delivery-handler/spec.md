# Spec Delta

## MODIFIED Requirements

### Requirement: Delivery Handler Operations

`windUp()` SHALL open the handler's surface (streaming: construct the live card uncommitted, posting nothing until it commits, per `deferred-progress-surface`; silent: nothing). `handleEvent(event)` SHALL apply a progress tick. `deliver(payload)` SHALL land the answer and return `{ ok: true, ts?, notified }` or `{ ok: false, error }`, where `notified` reports whether the delivery itself produced a Slack notification.

#### Scenario: Deferred streaming handler posts nothing at windUp

- **GIVEN** a streaming handler that has been wound up
- **WHEN** `windUp()` returns and no committing event has arrived
- **THEN** no Slack message and no progress card exist
- **AND** `deliver(payload)` from that uncommitted state posts the final blocks via `chat.postMessage` at the landing target and returns `notified: true`

### Requirement: Handler Selection And Mid-Run Switching

The system SHALL select a turn's initial handler from the resolved session's `deliveryMode` (`"invisible"` → silent, otherwise streaming) and call `windUp()` before Claude runs. Stream events SHALL be routed through a stable callback that forwards to whichever handler is currently active. The system SHALL expose a `setDelivery(next)` primitive that performs `windDown()` on the current handler, installs `next`, then calls `windUp()` on it.

#### Scenario: Initial handler chosen from session deliveryMode

- **GIVEN** a turn whose resolved session has `deliveryMode: "invisible"`
- **WHEN** the turn starts
- **THEN** the silent handler is selected and wound up (no live card appears)

#### Scenario: A handler installed mid-run receives subsequent events

- **GIVEN** a turn that started with the silent handler
- **WHEN** `setDelivery(streaming)` runs mid-turn and later tool events are emitted
- **THEN** the new streaming handler receives those events and commits per the commit predicate, counting only events after the switch
- **AND** events emitted before the switch are not retroactively shown

#### Scenario: setDelivery tears down the old surface before opening the new one

- **GIVEN** a turn running with the streaming handler whose card is live
- **WHEN** `setDelivery(silent)` runs
- **THEN** the streaming card is torn down (windDown) and the silent handler is wound up
- **AND** the final answer for the turn is delivered silently

#### Scenario: Switching away from an uncommitted deferred surface leaves no trace

- **GIVEN** a turn whose streaming surface has not committed
- **WHEN** `setDelivery(silent)` runs
- **THEN** the teardown posts nothing and deletes nothing
- **AND** the silent handler delivers the turn

## REMOVED Requirements

### Requirement: Streaming Surface Deferral Decision

**Reason**: Every streaming surface opens deferred, so there is no per-turn decision.
**Migration**: None. The message-processing entry point no longer derives a flag from the trigger type.

### Requirement: Deferral Flag Overrides

**Reason**: No caller sets a deferral flag. The plugin SDK's thread-conversation start, the investigation engine's background rounds and button continuations all open deferred.
**Migration**: Callers drop the flag.

### Requirement: Deferral Governs Only The Initial windUp

**Reason**: A mid-run switch into streaming opens a deferred surface like any other.
**Migration**: None. The switched-in card opens per the commit predicate.
