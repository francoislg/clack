## MODIFIED Requirements

### Requirement: Summary digest reports spend

The summary digest SHALL report the approximate dollar cost and total tokens consumed over the reporting window by calling `find_recent_interactions` scoped to the idler's system actor (`plugin: "idler"`) with `trigger_type: "scheduled"`, `include: ["usage", "context"]`, and a lower bound matching the activity log's window, rendering the returned `totalUsage` as a spend line `🧮 Spend: <totalUsage.summary>`.

#### Scenario: Claude copies the server summary

- **WHEN** the digest renders the spend line
- **THEN** it copies the server-formatted `summary` verbatim
- **AND** Claude does not compute or reformat any usage figure itself

#### Scenario: Usage-only request stays bounded

- **WHEN** the summary requests the usage and context sections (no entries)
- **THEN** the tool result stays bounded, so the aggregate is always readable regardless of how many fires ran in the window

#### Scenario: Usage line is omitted only on a failed call

- **WHEN** the digest is composed
- **THEN** it renders the usage line directly from `totalUsage`, which is always present (zero when the window had no sessions)
- **AND** it omits the line ONLY if the `find_recent_interactions` call itself fails, in which case the digest still posts

#### Scenario: Usage is captured at session finalization

- **WHEN** a work fire executes, whether or not it posts visible output
- **THEN** its token usage is captured at session finalization
- **AND** the reported figures therefore reflect every work fire in the window, not only the fires that produced visible Slack messages

## ADDED Requirements

### Requirement: Summary digest reports context usage

The summary digest's spend call SHALL request `include: ["usage", "context"]`, and the digest SHALL render the returned `contextUsage` as a line `🧱 Context: <contextUsage.summary>` placed just before the spend line, copied verbatim.

#### Scenario: Claude copies the server summary

- **WHEN** the digest renders the context line
- **THEN** it copies `contextUsage.summary` verbatim and computes no figure itself

#### Scenario: Line omitted without data

- **WHEN** `contextUsage.sessions` is `0`, or the `find_recent_interactions` call failed
- **THEN** the digest omits the context line and still posts
