## 1. Context usage module

- [x] 1.1 Export `formatTokenCount` from `src/claude/usage.ts`
- [x] 1.2 Create `src/claude/contextUsage.ts`: `TurnContextUsage` type + permissive `turnContextUsageZod`; `projectContextUsage(report)`; `captureContextUsage(query, timeoutMs)` (summary detail, timeout race, warn + `undefined` on failure); `aggregateContextUsage(records per session)` → `ContextAggregate` with `summary`; `formatBaselineContextLine(tier, report)` for the smoke log
- [x] 1.3 Unit tests in `src/claude/contextUsage.test.ts` (projection drops free/buffer, flags deferred; capture timeout and rejection; aggregate peak/avg/heaviest/summary incl. the spec examples and the empty case; malformed records skipped; smoke line format)

## 2. Per-turn capture and persistence

- [x] 2.1 `src/sessions.ts`: `contextUsage?: TurnContextUsage` on `SessionAssistantMessage`
- [x] 2.2 `src/claude/index.ts`: `contextUsage?` on `ClaudeResponse`; keep the latest `Query` from `onQuery`; on a successful `result`, await `captureContextUsage` before `break`, and put it on the success response (both the answered and the platform-limit path)
- [x] 2.3 `src/slack/handlers/handlerResponse.ts`: stamp `response.contextUsage` on the answered, skipped and error assistant messages
- [x] 2.4 Tests: askClaude settles with `contextUsage` from a mocked Query, without it when the call rejects, and from the LATEST Query when `onQuery` fires more than once (warm-spare claim / resume fallback); handlerResponse stamps it on all three message kinds

## 3. Startup smoke test

- [x] 3.1 `src/claude/query.ts`: `clackQuery` accepts optional `onQuery(query)`, called right after `deps.query` returns; test it
- [x] 3.2 `src/startupBaselineSmoke.ts`: add the `owner` tier; pass `onQuery`; on the first assistant message capture the report before aborting and log the `baseline.context` line (warn on failure); tests updated

## 4. find_recent_interactions and the idler digest

- [x] 4.1 `src/tools/query/findRecentInteractions.ts`: `"context"` in `INCLUDE_SECTION_ENUM`; `contextUsage` on `SearchResult` from the full matched set (also on the no-sessions-dir path); tool description updated; tests: context-only projection (no `entries`/`totalUsage`), `include: ["usage", "context"]` both scoped by `since`, the no-sessions-dir path, and a context-only request builds no entry summaries
- [x] 4.2 `src/plugins/idler/prompts/summary.ts`: request `include: ["usage", "context"]` and render the `🧱 Context:` line before the spend line (omitted when `sessions` is 0 or the call failed); update `summary.test.ts`

## 5. Docs and verification

- [x] 5.1 Document the per-turn record and the smoke log line in the matching `docs/*.md` (conversation runtime) and the digest line in `docs/idler-plugin.md`
- [x] 5.2 `npm run check` passes; `openspec validate context-usage --strict` passes
