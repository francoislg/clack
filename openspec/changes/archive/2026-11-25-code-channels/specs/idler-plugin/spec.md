# Spec Delta

## ADDED Requirements

### Requirement: Summary links code channels

When an idler-requested change ran in a code channel, the plugin SHALL record the channel id on the change's activity entry, and the summary digest SHALL render a link to that code channel next to the change's PR.

#### Scenario: Change with a code channel

- **WHEN** an idler-requested change ends with a code channel id in its outcome
- **THEN** its activity entry carries the code channel id
- **AND** the next summary digest links the code channel beside the change's PR

#### Scenario: Change without a code channel

- **WHEN** an idler-requested change ends with no code channel id
- **THEN** the digest renders the change as it does without code channels
