## Context

Agent SDK 0.3.311's `Query.getContextUsage({ detail })` returns the CLI's `/context` report. A probe against that SDK showed:

- `summary` answers locally in about 20–80 ms; `full` takes 160–420 ms and calls the count-tokens API. `summary` runs about 20% above `full` but carries the same fields, including `messageBreakdown.toolCallsByType`, `mcpTools` and `mcpInstructions`.
- `systemPromptSections` and `systemTools` are absent when `systemPrompt` is a plain string, which is how Clack passes it. The system prompt is one `system_prompt` category.
- It answers after the `init` message and while the stream is open. On a string-prompt query it fails once the `result` has been yielded ("Query closed before response received").
- A large part of a session can sit in `messages` as attachments, e.g. `deferred_tools_delta`, which no byte budget sees.

The user wants this in logs and session files for debugging, not in Slack or the app, except for the idler (Night Shift) morning digest.

## Goals / Non-Goals

**Goals:** per-category numbers per role at boot in the logs; a per-turn record on the session file; a context line in the idler digest.

**Non-Goals:** token budgets, alerts or owner DMs; replacing the byte budgets (CI cannot get token counts); `full` detail; worker-mode and `clackQuery` utility runs; a per-section split of Clack's own system prompt.

## Decisions

1. **`summary` everywhere.** It answers locally, needs no API call, and the estimate is consistent from run to run, which is what a comparison needs. `full` is not used.
2. **Capture at the result, before the break.** In `askClaude`'s `driveRunToCompletion`, on a successful `result` the driver awaits the capture and only then `break`s (the break closes the Query). The `Query` comes from the existing `onQuery` callback, which also fires for a warm spare's claimed Query and on the resume fallback; the latest one is kept. The capture is raced against a 2 s timeout. Failed results record nothing.
3. **One module, `src/claude/contextUsage.ts`.** It holds the `TurnContextUsage` type and its permissive zod schema, the pure projection from `SDKControlGetContextUsageResponse`, `captureContextUsage(query, timeoutMs)`, the aggregate over sessions, and the smoke-log formatter. Token formatting reuses `formatTokenCount` from `src/claude/usage.ts` (exported).
4. **Per-thread numbers.** Each record covers the whole conversation up to that turn, so the aggregate takes a session's peak over all its records and its tool totals from its last record, instead of summing turns.
5. **Smoke test gets the Query through `clackQuery`.** `clackQuery` gains an optional `onQuery(query)` callback, called right after `deps.query(...)` returns, like `clackSession`'s. The smoke captures on the first assistant message, before it aborts. It adds the `owner` tier and logs one `baseline.context` line per role.
6. **Aggregate lives with the reader.** `find_recent_interactions` already loads the session files for the `usage` section; the `context` section reuses that load and parses each assistant message's `contextUsage` through the zod schema, skipping malformed ones.
7. **Digest copies a server string.** As with spend, the digest copies `contextUsage.summary` verbatim; Claude computes nothing.

## Risks / Trade-offs

- [The control request is alpha-adjacent and can change in an SDK bump] → the projection reads only documented fields, everything is optional in the zod schema, and a failure leaves the field absent.
- [The capture adds up to the timeout to each turn's teardown] → `summary` is local (tens of ms); the 2 s cap bounds a stuck CLI. Delivery happens inside the turn through `submit_response`, so the user does not wait on it.
- [Estimates shift when the CLI's estimator changes] → numbers are for comparison within one SDK version.
- [Session files grow] → a record is a few hundred bytes per turn: categories and per-tool numbers, no content.
