# switch-delivery-context-tool Specification

## Purpose

Expose an MCP tool that allows Claude to switch between streaming and silent delivery modes mid-turn, enabling dynamic adaptation of the response UX without waiting for the next turn.

## Requirements

### Requirement: switch_delivery_context Tool

The system SHALL expose an MCP tool `switch_delivery_context`, available only on interactive triggers, that takes a delivery mode (`"streamer" | "invisible"`) and switches the in-flight delivery for the current turn immediately by calling a `deliveryControl.switchTo(mode)` handle provided by the delivery orchestrator — it SHALL NOT manipulate any streamer directly. The tool SHALL return a `textResult` so Claude continues the turn.

#### Scenario: switchTo swaps delivery and persists the mode

- **WHEN** `deliveryControl.switchTo(mode)` runs
- **THEN** it performs `setDelivery(handlerFor(mode))`
- **AND** it persists the new mode as the session's `deliveryMode` so subsequent turns follow it

#### Scenario: Switching invisible→streamer surfaces the card on this turn

- **GIVEN** an interactive turn that started with `deliveryMode: "invisible"` (no card)
- **WHEN** Claude calls `switch_delivery_context("streamer")` mid-turn
- **THEN** a streaming card is wound up immediately and captures subsequent tool events
- **AND** the session's `deliveryMode` is persisted as `"streamer"`
- **AND** the turn continues (the tool returned a non-terminal result; it is not a terminator)

#### Scenario: Switching streamer→invisible removes the card and goes silent

- **GIVEN** an interactive turn that started with the streaming card live
- **WHEN** Claude calls `switch_delivery_context("invisible")`
- **THEN** the card is torn down and the remainder of the turn delivers silently
- **AND** the session's `deliveryMode` is persisted as `"invisible"`

#### Scenario: Switching to the active mode is a no-op

- **GIVEN** an interactive turn currently in streaming mode
- **WHEN** Claude calls `switch_delivery_context("streamer")`
- **THEN** no surface is torn down or recreated and nothing is re-persisted (`switchTo` is idempotent)

#### Scenario: Tool is absent in non-interactive contexts

- **GIVEN** a channelless cron run or a worker-mode turn
- **WHEN** the tool schema is assembled
- **THEN** `switch_delivery_context` is not offered, since there is no live streaming surface to switch
- **AND** it is offered only on the interactive triggers: mentions, reactions, direct messages, auto-respond, and thread replies
