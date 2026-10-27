# Spec Delta

## MODIFIED Requirements

### Requirement: Configuration Gate

The scheduled message tools SHALL only be available when `config.cron.userSchedules` is `true` AND `config.cron.enabled` is `true`. They SHALL be registered on the core group `clack:scheduling` and be in a turn's tool list once that group is loaded. If `config.cron.enabled` is `false` and `config.cron.userSchedules` is `true`, the system SHALL log a warning at config load and treat `userSchedules` as `false` for the lifetime of that boot.

#### Scenario: Feature disabled (default)

- **WHEN** `config.cron.userSchedules` is not set or is `false`
- **THEN** the tool server does NOT register `schedule_reminder`, `list_reminders`, `cancel_reminder`, `create_scheduled_message`, `cancel_scheduled_message`, `list_scheduled_messages`, `update_scheduled_message`, `run_scheduled_message_now`, or `get_scheduled_message_runs`

#### Scenario: Feature enabled

- **WHEN** `config.cron.userSchedules` is `true`
- **AND** `config.cron.enabled` is `true`
- **AND** a Slack client is available in the tool context
- **THEN** the tool server registers all scheduled-message and reminder tools on `clack:scheduling`
- **AND** they are in the turn's tool list once `clack:scheduling` is loaded: attached through `attach_integration("clack:scheduling")`, pre-attached, or resumed

#### Scenario: Feature enabled but no Slack client

- **WHEN** `config.cron.userSchedules` is `true`
- **AND** no Slack client is available (e.g., test context)
- **THEN** the tool server does NOT register the scheduled message tools

#### Scenario: Invalid combination coerced

- **WHEN** `config.cron.enabled` is `false`
- **AND** `config.cron.userSchedules` is `true`
- **THEN** the system SHALL log a warning naming both keys
- **AND** treat `userSchedules` as `false` for all gating decisions during that boot
- **AND** the persisted config file is NOT rewritten (the value is coerced in-memory only)

#### Scenario: Tools absent until the group loads

- **WHEN** the feature is enabled and a turn has not loaded `clack:scheduling`
- **THEN** none of the scheduled-message or reminder tools are in the turn's tool list
- **AND** after `attach_integration("clack:scheduling")` they are
