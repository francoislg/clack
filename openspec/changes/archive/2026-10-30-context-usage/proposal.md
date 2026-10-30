## Why

The byte budgets measure only the inline tool schemas and the baseline instruction files, and the startup smoke test logs one total per role. Neither shows where a session's context goes: the CLI's own prompt and built-in tools, deferred-tool listings, MCP instructions, topics, or the tool results that pile up in a thread. Agent SDK 0.3.311's `Query.getContextUsage()` reports all of it per category, so it can be recorded for debugging, and the idler's morning digest can report what the night's fires cost in context.

## What Changes

- The startup smoke test reads `getContextUsage({ detail: "summary" })` on each role's minimal session and logs one line per role with the per-category totals, the heaviest MCP tools, MCP instructions per server, and the attachments breakdown (which carries the deferred-tool listing). The `owner` tier joins `user`/`dev`/`admin`. Logs only: no DM, no Slack surface.
- Each `askClaude` turn that ends in a successful result reads a `summary` context usage before the query closes and records it on the turn's assistant message as `contextUsage`: the context total, the window size, the non-zero categories, and the per-tool call/result tokens.
- `find_recent_interactions` gains an `include: ["context"]` section: a server-side aggregate over the matched sessions with the peak context per session (max and average across sessions), the heaviest tools, and a ready-to-print `summary`.
- The idler summary digest requests that section and adds a `🧱 Context:` line before the spend line.
- The byte budgets and their boot check are unchanged; CI still enforces them.

## Capabilities

### New Capabilities

- `session-context-usage`: per-turn capture of the CLI's context usage report onto the session's assistant messages, and its server-side aggregation over a set of sessions.

### Modified Capabilities

- `claude-code-integration`: the startup baseline smoke test also logs the per-category context usage report, and measures the `owner` tier.
- `find-recent-interactions`: a `context` include section.
- `idler-plugin`: the summary digest reports context usage.
- `sdk-session-wrapper`: `clackQuery` accepts an optional `onQuery` callback, like `clackSession`.

## Impact

- `src/claude/query.ts` (`clackQuery` gains an optional `onQuery`), `src/claude/index.ts` (capture at the result), `src/claude/contextUsage.ts` (new: record type, zod schema, projection, capture with timeout, aggregation), `src/claude/usage.ts` (export `formatTokenCount`), `src/sessions.ts` (assistant message field), `src/slack/handlers/handlerResponse.ts` (stamp on answered, skipped and error-path messages), `src/startupBaselineSmoke.ts`, `src/tools/query/findRecentInteractions.ts`, `src/plugins/idler/prompts/summary.ts`, docs.
- Per turn: one local control request (about 20–80 ms, no API call), capped by a timeout; a failure leaves the field absent.
- Worker-mode runs (`executeChange`) and `clackQuery` utility runs record nothing.
