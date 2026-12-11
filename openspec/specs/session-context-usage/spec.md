# session-context-usage Specification

## Purpose
Record the Claude Code CLI's context usage report for each query turn on the session file, and aggregate those records over a set of sessions, so context growth and the tools that drive it can be debugged and reported.

## Requirements

### Requirement: Capture the context usage of each query turn

When an `askClaude` run's SDK stream yields a successful `result` message, the system SHALL call `getContextUsage({ detail: "summary" })` on the run's live `Query` before the query closes, and SHALL carry the projected record on the run's `ClaudeResponse` as `contextUsage`. The call SHALL be bounded by a timeout; a failure or timeout SHALL be logged and leave `contextUsage` absent without affecting the turn's outcome. Worker-mode runs and `clackQuery` utility runs SHALL NOT capture it.

#### Scenario: Successful turn carries the record

- **WHEN** a query turn's stream yields a successful `result`
- **THEN** the system requests a `summary` context usage from that turn's `Query` before ending its iteration
- **AND** the run settles with `contextUsage` set to the projected record

#### Scenario: Capture failure never fails the turn

- **WHEN** `getContextUsage` rejects or does not answer within the timeout
- **THEN** the run settles exactly as it would without capture, with `contextUsage` absent
- **AND** a warning is logged

#### Scenario: Warm spare and resume fallback use the live Query

- **WHEN** the run's `Query` was claimed from a warm spare, or replaced by the resume fallback
- **THEN** the capture uses the `Query` most recently handed to `onQuery`

#### Scenario: Worker-mode and utility runs capture nothing

- **WHEN** a worker-mode `executeChange` run or a `clackQuery` utility call completes
- **THEN** no `getContextUsage` call is made and no `contextUsage` field is produced

### Requirement: Context usage record shape

The record SHALL hold `totalTokens` and `maxTokens` (the report's `totalTokens` and `rawMaxTokens`), `categories` (each category with `kind` `used` or `deferred` and non-zero tokens, as `{ name, tokens, id?, deferred? }`), and `toolCalls` (the report's `messageBreakdown.toolCallsByType`, as `{ name, callTokens, resultTokens }`, empty when the breakdown is absent). It SHALL hold no message content.

#### Scenario: Free and buffer rows are dropped

- **WHEN** the report lists `free_space` and `autocompact_buffer` rows
- **THEN** the record's `categories` omits them

#### Scenario: Deferred rows are flagged

- **WHEN** the report lists an `mcp_tools_deferred` row with non-zero tokens
- **THEN** the record keeps it with `deferred: true`

#### Scenario: Zero-token rows are dropped

- **WHEN** a `used` or `deferred` row reports zero tokens
- **THEN** the record's `categories` omits it

#### Scenario: Tool calls are projected

- **WHEN** the report's `messageBreakdown.toolCallsByType` lists entries
- **THEN** the record's `toolCalls` carries each as `{ name, callTokens, resultTokens }`

#### Scenario: No breakdown means no tool calls

- **WHEN** the report has no `messageBreakdown`
- **THEN** the record's `toolCalls` is an empty array

### Requirement: Persist the record on the turn's assistant message

The system SHALL stamp the response's `contextUsage` onto the `SessionAssistantMessage` the turn appends, whether the turn answered, skipped or recorded an error. Readers SHALL parse the field with a permissive zod schema: a message without it, or with a malformed one, SHALL load as having no record.

#### Scenario: Skipped turn keeps its record

- **WHEN** a turn ends with `skip_response` and its response carries `contextUsage`
- **THEN** the appended skipped message carries the same `contextUsage`

#### Scenario: Error turn keeps its record

- **WHEN** a turn ends with an error and its response carries `contextUsage`
- **THEN** the appended error assistant message carries the same `contextUsage`

#### Scenario: Legacy message reads as no record

- **WHEN** an assistant message persisted before this change is read for aggregation
- **THEN** it contributes no context data and causes no error

### Requirement: Context aggregate over a set of sessions

The system SHALL compute, server-side, a context aggregate over a set of persisted sessions, holding `sessions` (the count with any record), `peakTokens`, `averagePeakTokens`, `heaviestTools` (the five largest, by summed `callTokens + resultTokens`) and a `summary` string.

#### Scenario: Per-session figures

- **WHEN** a session has several recorded messages
- **THEN** its peak is the largest `totalTokens` among them
- **AND** its tool totals come from its last recorded message only, since each record covers the whole conversation so far
- **AND** `peakTokens` is the largest session peak and `averagePeakTokens` the rounded mean of session peaks

#### Scenario: Tool names

- **WHEN** the aggregate lists a tool
- **THEN** `heaviestTools[].name` keeps the full wire name
- **AND** `summary` renders it without its `mcp__<server>__` prefix

#### Scenario: Summary line

- **WHEN** two sessions peak at 142,000 and 61,000 tokens and the heaviest tools are `mcp__github__get_file_contents` at 41,000 and `mcp__google__read_drive_file` at 18,000
- **THEN** `summary` is `peak 142K · avg 102K per session · heaviest tools: get_file_contents 41.0K · read_drive_file 18.0K`

#### Scenario: No recorded sessions

- **WHEN** no matched session has a record
- **THEN** the aggregate has `sessions: 0`, zero peaks, no tools, and `summary` `no context data`
