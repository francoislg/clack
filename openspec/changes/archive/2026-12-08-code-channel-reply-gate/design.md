# Design

## Context

`handleCodeChannelMessage` (`src/codeChannels/frontRoute.ts`) filters bot, system and seed messages, checks repo read access, adds the thread parent, then calls `processMessage` with `triggerType: "mentions"` inside the channel's serial queue (`enqueueForChannel`). `mentions` turns get no `skip_response`, and `codeChannelSection` (`src/claude/promptBuilder.ts`) says "Every message here is addressed to you."

Auto-respond already has the gate this change needs. `src/claude/preAnalysis.ts` holds the classifiers: `runPreAnalysis` (level-keyed respond/skip/stop) and `runActiveRunPreAnalysis` (append/skip). `src/slack/handlers/autoRespond.ts` fetches recent messages and resolves @mentions to names (`fetchEnrichedContext`, `enrichForPreAnalysis`, `resolveAnalysisText`), measures the time since the bot last spoke, holds the working indicator (`holdWorkingStatus`) and passes the verdict to `processMessage` as `preAnalysis`.

## Goals / Non-Goals

**Goals:**
- Reuse the auto-respond classifiers and enrichment rather than add a third classifier.
- Keep the change local to the code-channel route; no change to auto-respond behavior.

**Non-Goals:**
- A "stop" or disengage state for code channels: the channel lives as long as the branch.
- Gating slash commands, button clicks or forwarded requests: they never pass through the message route.
- Exposing `skip_response` on code-channel turns. The classifier decides before the turn.

## Decisions

### Gate in the route, before `processMessage`

The gate runs in `handleCodeChannelMessage`, inside the channel queue, after the access check and the parent-block fetch, so ordering between messages of a channel is unchanged and a user without read access still gets the refusal without a classifier call. Its own module, `src/codeChannels/replyGate.ts`, takes the message, channel entry and client and returns `{ verdict, workingHold }` or `null` (skip); `frontRoute.ts` stays a thin router. Dependencies (classifiers, active-run lookup, hold, config) are injected like `CodeChannelRouteDeps` so tests mock the boundary.

Alternative: offer `skip_response` on the full turn and let the main model skip. Rejected by the user in favor of auto-respond's pre-turn evaluation; it also costs a full turn per skipped message.

### Explicit mention detection

A message whose raw text contains `<@botUserId>` bypasses the classifier. The route already resolves `botUserId` and strips the mention; the check reads the raw text before stripping. A message with nothing to classify (no text and no image, such as a lone PDF upload) also bypasses the classifier and becomes a turn, as it does without the gate.

### Classifier choice and prompt

- No live run in the thread: `classifyThreadMessage` (see "Fail open in code channels only") at level `"medium"` or `"high"` from `codeChannels.attention`. Both levels return only respond/skip, so no stop handling is needed.
- A live run in the thread for this message (`getForChannelMessage(channel, replyTs, user)` with status `running`): `runActiveRunPreAnalysis`.

The `preAnalysisContext` argument carries a code-channel context: this is the Slack channel for one code change (repo, branch, and the change's original request when readable: the trigger text of the front session, `getSession(entry.frontSessionId)`, falling back to repo and branch only when the session is missing or unreadable); people coordinate here with each other as well as with Clack; a message addressed to another person (an @mention of someone other than Clack, a reply to a colleague, a status note such as "the video should be coming soon") is side-talk even when the change's requester wrote it; questions or requests about the change, its PR, tests or Clack's last answer are for Clack. The shared pre-analysis context (`loadPreAnalysisContext`) is passed as for auto-respond.

History: thread replies (`conversations.replies`, last 10 before the message) for a threaded message; the channel's last 10 top-level messages (`conversations.history`) for a top-level one. `secondsSinceLastBotMessage` is computed from that history the same way auto-respond does.

### Fail open in code channels only

`runPreAnalysis` collapses a failed call to `"skip"`, so its caller cannot tell a failure from a verdict. Its body becomes `classifyThreadMessage`, which returns `"respond" | "skip" | "stop" | "failed"`; `runPreAnalysis` keeps its signature and maps `"failed"` to `"skip"`, so auto-respond and its tests are untouched. The gate calls `classifyThreadMessage` (which takes its message fields as one object, the level and deps after it) and maps `"failed"` to a turn with verdict `failed-open`; any other error inside the gate (the message link, the front-session read) also becomes a `failed-open` turn. `runActiveRunPreAnalysis` already fails toward `"append"`, which is fail-open, so it is used as is.

Alternatives: an `onFailure` option on `runPreAnalysis` (another positional argument on an eleven-argument function), or a separate code-channel classifier (duplicates the prompt and the level policy).

### Shared enrichment module

`enrichForPreAnalysis`, `fetchEnrichedContext`, `resolveAnalysisText` and the `RawMessage` / `PreAnalysisEnrichment` types move from `autoRespond.ts` to `src/slack/preAnalysisEnrichment.ts`. Both `autoRespond.ts` and `replyGate.ts` import from it directly (no re-export). The move gets its own unit tests in `preAnalysisEnrichment.test.ts`, taken over from whatever `autoRespond.test.ts` covers of these helpers.

### Working indicator and verdict

The gate takes `holdWorkingStatus(client, channel, replyTs)` before the classifier and releases it on skip or error; on a turn, the hold is released after `processMessage` returns, as auto-respond's caller does. The verdict goes to `processMessage` as `preAnalysis`, which already persists it on the turn. A mention or `attention: "always"` passes no `preAnalysis`.

### Config

`codeChannelsZod` gains `attention: z.enum(["always", "high", "medium"]).optional()` with a fail-fast error naming `codeChannels.attention`; the reader applies the `"medium"` default. The value is read per message, so a config reload applies without a restart.

### Prompt

`codeChannelSection` replaces "Every message here is addressed to you." with a line saying the message reached Clack because it is meant for it (mentioned, or judged so), so it answers it. The rest of the section is unchanged.

## Risks / Trade-offs

- [A work request is classified skip and never reaches the worker] → medium lean responds to anything plausibly about the change; an @mention always gets through; `attention: "high"` or `"always"` loosens it per deployment.
- [Extra latency of one classifier call per unmentioned message] → the working indicator shows during it; it uses the configured `preAnalysisModel`.
- [Per-channel queue holds later messages while the classifier runs] → same as today's turn serialization; the classifier is short compared with a turn.
- [The original request is unreadable from the front session] → the context falls back to repo and branch only.

## Migration Plan

No data migration. Deploying turns the gate on at `"medium"` for every open code channel. Rollback: set `codeChannels.attention: "always"`.
