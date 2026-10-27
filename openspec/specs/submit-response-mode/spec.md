# submit-response-mode Specification

## Purpose

Allow cron jobs to declare an explicit `submitResponseMode` that overrides auto-derivation of skip-response availability, constraining the schema to `{ skip_response: true }` for "skipped" mode and enabling tool-produced deliverables without competing `submit_response` confirmation messages.

## Requirements

### Requirement: submitResponseMode Field on Cron Jobs

The `CronJob` data model SHALL accept an optional `submitResponseMode` field with values `"always"`, `"optional"`, `"optional-post-to"`, or `"skipped"`. When the field is unset, the auto-derivation rules defined by the `skip-response` capability (allowSkip derived from triggerType + skipConditions) SHALL apply unchanged.

```ts
interface CronJob {
  // ... existing fields ...
  submitResponseMode?: "always" | "optional" | "optional-post-to" | "skipped";
}
```

#### Scenario: Field is optional

- **GIVEN** a `CronJob` row with no `submitResponseMode` field
- **WHEN** the row is loaded from disk
- **THEN** loading succeeds
- **AND** the in-memory record has `submitResponseMode === undefined`

#### Scenario: Field round-trips through persistence

- **GIVEN** a `CronJob` row created with `submitResponseMode: "skipped"`
- **WHEN** the row is serialized and reloaded from `data/state/cron-jobs.json`
- **THEN** the loaded record has `submitResponseMode === "skipped"`
- **AND** the field is present in the serialized JSON

#### Scenario: optional-post-to round-trips through persistence

- **GIVEN** a `CronJob` row created with `submitResponseMode: "optional-post-to"`
- **WHEN** the row is serialized and reloaded from `data/state/cron-jobs.json`
- **THEN** the loaded record has `submitResponseMode === "optional-post-to"`

#### Scenario: Field round-trips through reconcileCronJobs

- **GIVEN** a plugin-managed `CronJob` with `submitResponseMode: "skipped"` whose specKey matches an incoming spec that ALSO sets `submitResponseMode: "skipped"`
- **WHEN** `reconcileCronJobs` runs
- **THEN** the persisted record's `submitResponseMode` remains `"skipped"`
- **AND** `updateJob` is called with the spec's `submitResponseMode`

#### Scenario: Invalid value is rejected at config load

- **GIVEN** a cron-jobs.json row containing `submitResponseMode: "bogus"` (not one of the four valid values)
- **WHEN** the row is loaded
- **THEN** a warning is logged identifying the offending field and row
- **AND** the field is dropped from the in-memory record (or the row is rejected, matching how other invalid-typed cron fields are handled today)

### Requirement: Each submitResponseMode value has a precise semantic

Each `submitResponseMode` value SHALL carry a precise semantic: under `"always"` the run MUST deliver a response via `submit_response`; under `"optional"` the run MAY decline delivery via `submit_response({ skip_response: true })`; under `"optional-post-to"` the run has no bound primary channel and delivers via `deliver_to` or skips; under `"skipped"` the run MUST decline delivery.

#### Scenario: "always" omits skip_response

- **GIVEN** a cron job with `submitResponseMode: "always"`
- **WHEN** the `submit_response` schema is built
- **THEN** the `skip_response` parameter is NOT in the schema
- **AND** this matches the auto-derived default for scheduled runs without `skipConditions`

#### Scenario: "optional" offers an optional skip_response regardless of skipConditions

- **GIVEN** a cron job with `submitResponseMode: "optional"`
- **WHEN** the `submit_response` schema is built
- **THEN** the `skip_response` parameter IS in the schema, optional
- **AND** this matches the auto-derived behavior for scheduled runs WITH `skipConditions`, but is available whether or not `skipConditions` is set

#### Scenario: "optional-post-to" exposes deliver_to and allows skipping

- **GIVEN** a cron job with `submitResponseMode: "optional-post-to"`
- **WHEN** the `submit_response` schema is built
- **THEN** the schema exposes a `deliver_to` array and an OPTIONAL `skip_response`, but NOT the primary delivery fields (`blocks`, `message`, `table`, `reactions`, `post_top_level`, `attention_level`) and NOT the top-level `actions`/`post_to` path
- **AND** the run delivers via `deliver_to` (one or more entries, each carrying an explicit `channel` and a message-payload `response`) OR terminates with `skip_response: true`
- **AND** the `optional-` prefix mirrors `"optional"`: skipping is allowed

#### Scenario: "skipped" accepts only the terminator

- **GIVEN** a cron job with `submitResponseMode: "skipped"`, used when the run's actual deliverable is produced by another tool and `submit_response` is purely a run terminator
- **WHEN** the `submit_response` schema is built
- **THEN** the schema accepts ONLY `{ skip_response: true }`
- **AND** `blocks`, `actions`, `table`, `reactions`, `message`, `post_top_level`, and `attention_level` are all absent from the schema and rejected at the Zod boundary

### Requirement: submit_response Schema Variant for "skipped" Mode

When the active run's `submitResponseMode === "skipped"`, the `submit_response` tool SHALL use a Zod schema that accepts ONLY a single field:

```ts
{
  skip_response: z.preprocess(coerceBooleanString, z.literal(true)).optional();
}
```

The schema SHALL NOT include `blocks`, `actions`, `table`, `reactions`, `message`, `post_top_level`, or `attention_level`. Any of those keys in the input SHALL cause Zod to reject the call with an unknown-field error before the handler runs.

#### Scenario: Skipped schema accepts the correct shape

- **GIVEN** an active run with `submitResponseMode === "skipped"`
- **WHEN** Claude calls `submit_response({ skip_response: true })`
- **THEN** the call passes Zod validation
- **AND** the handler proceeds to the requiredTools gate, then to the skip branch
- **AND** the run is recorded as skipped

#### Scenario: Skipped schema rejects extra fields

- **GIVEN** an active run with `submitResponseMode === "skipped"`
- **WHEN** Claude calls `submit_response({ skip_response: true, blocks: [...] })`
- **THEN** Zod rejects the call with an error citing the unknown `blocks` field
- **AND** the handler is NOT invoked
- **AND** no message is delivered

#### Scenario: Skipped schema rejects attention_level field

- **GIVEN** an active run with `submitResponseMode === "skipped"`
- **WHEN** Claude calls `submit_response({ skip_response: true, attention_level: "off" })`
- **THEN** Zod rejects the call with an error citing the unknown `attention_level` field
- **AND** the handler is NOT invoked

#### Scenario: Skipped schema rejects skip_response: false

- **GIVEN** an active run with `submitResponseMode === "skipped"`
- **WHEN** Claude calls `submit_response({ skip_response: false })`
- **THEN** Zod rejects the call (literal type mismatch)
- **AND** the handler is NOT invoked

#### Scenario: Skipped schema treats an empty call as the skip

- **GIVEN** an active run with `submitResponseMode === "skipped"`
- **WHEN** Claude calls `submit_response({})`
- **THEN** the call passes Zod validation — the served JSON Schema lists `skip_response` as optional (a coercing `z.preprocess` field is never listed as required), and the validator agrees with it
- **AND** the handler proceeds to the requiredTools gate, then to the skip branch
- **AND** the run is recorded as skipped
- **AND** every call in this mode is the skip: `skip_response` is the only field Claude is taught to send, but its absence is not an error

### Requirement: Mode Precedence Over Auto-Derivation

When `submitResponseMode` is set on a cron job, it SHALL take precedence over the auto-derivation rules in `computeAllowSkip` (which derives `allowSkip` from `triggerType` and `skipConditions`): the schema gating SHALL be decided solely by the mode, whatever `skipConditions` holds, while `skipConditions` is still honored as guidance (the prompt builder may inject pre-check instructions when both are configured).

#### Scenario: Set modes resolve the same for any skipConditions

- **GIVEN** a cron job with `submitResponseMode` set, and `skipConditions` empty or non-empty
- **WHEN** the schema is built
- **THEN** `"always"` gives `allowSkip = false` with no `skip_response` in the schema
- **AND** `"optional"` gives `allowSkip = true` with `skip_response` in the schema, optional
- **AND** `"optional-post-to"` gives the optional-post-to schema (`deliver_to` array + optional `skip_response`, no primary fields, no top-level `actions`)
- **AND** `"skipped"` gives the skipped-only schema, where `allowSkip` is moot

#### Scenario: Unset mode with skipConditions allows skipping

- **GIVEN** a cron job with `submitResponseMode` unset AND a non-empty `skipConditions`
- **WHEN** the schema is built
- **THEN** auto-derivation applies and `allowSkip = true`

#### Scenario: Mode "always" overrides skipConditions

- **GIVEN** a cron job with `submitResponseMode: "always"` AND `skipConditions: "no PRs merged today"`
- **WHEN** the run fires and the session's `submit_response` schema is built
- **THEN** the schema does NOT include `skip_response`
- **AND** Claude cannot decline delivery even though `skipConditions` is set

#### Scenario: Mode "optional" works without skipConditions

- **GIVEN** a cron job with `submitResponseMode: "optional"` AND no `skipConditions`
- **WHEN** the run fires and the session's `submit_response` schema is built
- **THEN** the schema includes `skip_response` as an optional boolean

#### Scenario: Mode "optional-post-to" exposes deliver_to and optional skip

- **GIVEN** a cron job with `submitResponseMode: "optional-post-to"`
- **WHEN** the run fires and the session's `submit_response` schema is built
- **THEN** the schema includes `deliver_to` (an array of `{ channel, thread_ts?, response }` entries) and an optional `skip_response`
- **AND** the schema does NOT include `blocks`, `message`, `table`, `reactions`, `post_top_level`, `attention_level`, or a top-level `actions` field

#### Scenario: Unset mode preserves today's behavior

- **GIVEN** a scheduled cron job with `submitResponseMode` unset AND no `skipConditions`
- **WHEN** the run fires
- **THEN** the schema does NOT include `skip_response` (today's behavior)
- **AND** behavior is byte-identical to the pre-change implementation

### Requirement: requiredTools Gate Runs Before the Skip Branch

The existing `requiredTools` gate on `submit_response` SHALL fire BEFORE the skip branch under all three modes. A `"skipped"` run that has not satisfied `requiredTools` SHALL be rejected with the standard missing-tools error, even when the call is a valid `{ skip_response: true }`.

#### Scenario: Skipped run with unsatisfied requiredTools is rejected

- **GIVEN** an active run with `submitResponseMode: "skipped"` AND `requiredTools: ["mcp__trivia_rounds__post_questions"]`
- **AND** `mcp__trivia_rounds__post_questions` has NOT been called during this run
- **WHEN** Claude calls `submit_response({ skip_response: true })`
- **THEN** the gate returns the missing-tools error
- **AND** the run is NOT marked as skipped
- **AND** Claude is expected to call `post_questions` and retry

#### Scenario: Skipped run with satisfied requiredTools succeeds

- **GIVEN** an active run with `submitResponseMode: "skipped"` AND `requiredTools: ["mcp__trivia_rounds__post_questions"]`
- **AND** `mcp__trivia_rounds__post_questions` HAS been called at least once
- **WHEN** Claude calls `submit_response({ skip_response: true })`
- **THEN** the gate passes
- **AND** the skip branch executes
- **AND** the run is recorded as skipped successfully

### Requirement: Prompt Guidance for "skipped" Mode

The prompt builder SHALL include guidance in the scheduled-prompt context when `submitResponseMode === "skipped"` is set. The guidance SHALL instruct Claude that:

1. The run's actual deliverable is produced by one of the required tools (not by `submit_response`).
2. The only valid `submit_response` call is `{ skip_response: true }`, with no other fields.
3. Attempting to include `blocks`, `actions`, or other delivery fields will be rejected at the schema layer.

#### Scenario: Skipped-mode prompt hint is rendered

- **GIVEN** a scheduled session with `submitResponseMode: "skipped"`
- **WHEN** the prompt builder renders the additionalSystemPrompt
- **THEN** the prompt includes a `"skipped"`-mode hint
- **AND** the hint mentions `submit_response({ skip_response: true })` as the run terminator

#### Scenario: Skipped-mode hint is absent for other modes

- **GIVEN** a scheduled session with `submitResponseMode: "always"` (or unset, or "optional")
- **WHEN** the prompt builder renders the additionalSystemPrompt
- **THEN** the prompt does NOT include the `"skipped"`-mode hint

#### Scenario: skipConditions guidance still rendered when applicable

- **GIVEN** a scheduled session with `submitResponseMode: "optional"` AND a non-empty `skipConditions`
- **WHEN** the prompt builder renders the additionalSystemPrompt
- **THEN** the existing `skipConditions` pre-check guidance is rendered
- **AND** the `"skipped"`-mode hint is NOT rendered (since mode is `"optional"`, not `"skipped"`)

### Requirement: Channelless Delivery Context Forces Optional-Post-To Schema

When the active run's delivery context has no bound channel (a channelless dynamic cron job — `job.channel === undefined`), the `submit_response` tool SHALL use the `"optional-post-to"`-shape Zod schema (`deliver_to` array + optional `skip_response`, no primary delivery fields), regardless of the cron job's persisted `submitResponseMode`. `deliver_to` SHALL be the sole legitimate delivery path in channelless runs.

#### Scenario: Channelless rule applies for every persisted mode

- **GIVEN** a channelless dynamic cron job whose persisted `submitResponseMode` is absent, `"always"`, `"optional"`, `"optional-post-to"`, or `"skipped"`
- **WHEN** the `submit_response` schema is assembled
- **THEN** the schema is the `"optional-post-to"` shape
- **AND** the rule is mechanical: with no bound destination for `blocks` / etc., the schema MUST NOT offer those fields, and `deliver_to` carries an explicit `channel` per entry so the run can deliver

#### Scenario: Channelless run with neither deliver_to nor skip_response is a hard error

- **GIVEN** a channelless dynamic cron job
- **WHEN** Claude calls `submit_response` with NEITHER `deliver_to` nor `skip_response`
- **THEN** a hard error is returned to Claude, never a silent success

#### Scenario: Channelless run gets optional-post-to schema

- **GIVEN** a dynamic cron job with no `channel` field
- **WHEN** the job fires and the `submit_response` Zod schema is assembled for the session
- **THEN** the schema accepts `deliver_to` (an array of destination entries) and an optional `skip_response: z.literal(true)`
- **AND** the schema rejects `text`, `blocks`, `table`, `reactions`, `message`, `post_top_level`, top-level `actions`, top-level `additional_messages`, top-level `thread_replies`, and `attention_level`
- **AND** the schema does NOT include any of those rejected keys in its description / parameter list shown to Claude

#### Scenario: Channelless rule overrides persisted submitResponseMode === "always"

- **GIVEN** a channelless dynamic cron job whose persisted `submitResponseMode` is `"always"`
- **WHEN** the job fires and the `submit_response` schema is assembled
- **THEN** the assembled schema is the `"optional-post-to"`-shape (channelless rule wins)
- **AND** Claude cannot deliver a primary response via `submit_response`, but CAN deliver via `deliver_to`

#### Scenario: Channelless rule overrides persisted submitResponseMode === "optional"

- **GIVEN** a channelless dynamic cron job whose persisted `submitResponseMode` is `"optional"`
- **WHEN** the job fires and the `submit_response` schema is assembled
- **THEN** the assembled schema is the `"optional-post-to"`-shape (channelless rule wins)

#### Scenario: Channel-bound run with persisted submitResponseMode still wins for that mode

- **GIVEN** a dynamic cron job with `channel: "C123"` and persisted `submitResponseMode: "always"`
- **WHEN** the job fires
- **THEN** the assembled schema follows the `"always"` shape (NO `skip_response` field)
- **AND** the channelless rule does NOT apply because the delivery context has a bound channel

#### Scenario: Channelless run delivers via deliver_to

- **GIVEN** a channelless dynamic cron job
- **WHEN** the run fires and Claude calls `submit_response({ deliver_to: [{ channel: "C456", response: { blocks: [...] } }] })`
- **THEN** the entry's message is posted to `C456`
- **AND** the run is recorded with `status: "success"` and `responseTs` from the first posted message

#### Scenario: Channelless run without deliver_to records as skipped

- **GIVEN** a channelless dynamic cron job
- **WHEN** the run fires and Claude calls `submit_response({ skip_response: true })` with no `deliver_to`
- **THEN** the Zod validation passes
- **AND** the run is recorded with `status: "skipped"` and no `responseTs`
- **AND** no error DM is sent to creator or owner (skip is not a failure)

### Requirement: submit_response schema-selection precedence

The `submit_response` schema selection SHALL follow this precedence: (1) a channelless delivery context → the `"optional-post-to"` shape (mechanical); (2) otherwise, the persisted `submitResponseMode` if set → that shape; (3) otherwise, the auto-derivation rules from the `skip-response` capability.

#### Scenario: Channel-bound run without a mode falls back to auto-derivation

- **GIVEN** a dynamic cron job with `channel: "C123"` and no persisted `submitResponseMode`
- **WHEN** the `submit_response` schema is assembled
- **THEN** the shape comes from the auto-derivation rules of the `skip-response` capability

### Requirement: submit_response Schema Variant for "optional-post-to" Mode

When the active run's `submitResponseMode === "optional-post-to"`, the `submit_response` tool SHALL use a Zod schema that exposes EXACTLY two fields, `deliver_to` and an OPTIONAL `skip_response`:

```ts
{
  skip_response?: z.literal(true);   // optional terminator
  deliver_to?: Array<{
    channel: string;                 // REQUIRED explicit destination
    thread_ts?: string;              // optional — reply into this thread vs top-level
    response: MessagePayload;        // shared message-content entity (blocks + thread_replies? + actions? + suppress_unfurls? + reactions?)
  }>;
}
```

It SHALL NOT include `blocks`, `message`, `table`, `reactions`, `post_top_level`, `attention_level`, a top-level `actions` field, or the top-level `additional_messages` / `thread_replies` fields, and SHALL reject any excluded key at the Zod boundary.

#### Scenario: Optional-post-to sits between optional and skipped

- **WHEN** a run uses `submitResponseMode === "optional-post-to"`
- **THEN** it is the middleground between `"optional"` (full primary schema, may skip) and `"skipped"` (terminator only)
- **AND** the run delivers by emitting `deliver_to` entries — each carrying its own explicit `channel` — OR terminates with `skip_response: true`

#### Scenario: Optional-post-to schema accepts a deliver_to entry

- **GIVEN** an active run with `submitResponseMode === "optional-post-to"`
- **WHEN** Claude calls `submit_response({ deliver_to: [{ channel: "C123", response: { blocks: [...] } }] })`
- **THEN** the call passes Zod validation
- **AND** the handler delivers the entry's message to `C123`
- **AND** the run is recorded with `status: "success"` and `responseTs` from the first posted message

#### Scenario: Optional-post-to schema accepts a bare skip

- **GIVEN** an active run with `submitResponseMode === "optional-post-to"`
- **WHEN** Claude calls `submit_response({ skip_response: true })`
- **THEN** the call passes Zod validation
- **AND** the run is recorded as skipped

#### Scenario: Optional-post-to schema rejects primary delivery fields

- **GIVEN** an active run with `submitResponseMode === "optional-post-to"`
- **WHEN** Claude calls `submit_response({ blocks: [...] })`
- **THEN** Zod rejects the call citing the unknown `blocks` field
- **AND** the handler is NOT invoked
- **AND** no message is delivered

#### Scenario: Optional-post-to call with neither deliver_to nor skip is a hard error

- **GIVEN** an active run with `submitResponseMode === "optional-post-to"`
- **WHEN** Claude calls `submit_response({})` (no `deliver_to`, no `skip_response`)
- **THEN** the handler returns an error to Claude indicating it must provide `deliver_to` or `skip_response`
- **AND** the run is NOT silently recorded as a successful skip

### Requirement: Optional-post-to handler resolves each call to exactly one outcome

In `"optional-post-to"` mode the handler SHALL resolve each call to exactly one outcome: `deliver_to` present and non-empty → deliver each entry (see the `submit-response-deliver-to` capability) and record success; `skip_response: true` with no `deliver_to` (or an empty `deliver_to`) → record a skip; neither `deliver_to` nor `skip_response` (e.g. `submit_response({})`) → a hard error returned to Claude (`recordError`), NOT a silent skip.

#### Scenario: Skip with an empty deliver_to records a skip

- **GIVEN** an active run with `submitResponseMode === "optional-post-to"`
- **WHEN** Claude calls `submit_response({ skip_response: true, deliver_to: [] })`
- **THEN** the run is recorded as skipped

#### Scenario: Missing both fields is recorded as an error

- **GIVEN** an active run with `submitResponseMode === "optional-post-to"`
- **WHEN** Claude calls `submit_response({})`
- **THEN** the handler calls `recordError` and returns a hard error to Claude
