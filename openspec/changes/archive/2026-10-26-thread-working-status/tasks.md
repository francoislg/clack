# Tasks

## 1. Slack SDK bump

- [x] 1.1 Move `@slack/web-api` to ^8.2.0 and `@slack/types` to ^3.2.0 together (`npx npm@latest install`), and set `engines.node` to `>=20`; verify `npm ls @slack/types` shows a single copy and `npm run check` passes. Lands as its own commit.

## 2. Working indicator module

- [x] 2.1 Create `src/slack/agentSessionStatus.ts` with `holdWorkingStatus(client, channelId, threadRoot)` per design decision 1 (per-thread holder count, `processing` on first hold, 60 s keepalive, `active` through `debounce()` from `src/debounce.ts` with a 1 s grace when the count reaches zero, idempotent `release()`, best-effort calls logged at debug) and `requestStop(client, channelId, threadRoot)` marking the thread's live holds `stopRequested` and sending `active` only when the thread has no hold; add `src/slack/agentSessionStatus.test.ts` with fake timers and `createSlackClientMock()` covering: one `processing` for overlapping holds, no `active` while a hold remains, a re-hold within the grace cancels `active`, the keepalive re-sends and stops on last release, double release, a failing `setStatus` that throws nothing to the caller, `requestStop` reaching only that thread's holds, `requestStop` sending `active` with no hold and nothing while a hold remains, and `active` (with no later `processing`) once the stopped holds release.
- [x] 2.2 Add `isWorkingStatusSurface(triggerType, dmType)` to the same module per design decision 2 (true for `threadReply`, `mentions`, and `directMessages` with `dmType: "agent"`), with unit tests for every `TriggerType` and each `dmType`, naming `autoRespond` (which plugin-opened thread conversations borrow) and `channelReply` as false; verify with `npm run test:related -- src/slack/agentSessionStatus.ts`.

## 3. Holders

- [x] 3.1 In `processMessage` (`src/slack/handlers/core.ts`), take a hold right after `const config = deps.getConfig()` when `isWorkingStatusSurface` is true (root `threadTs ?? messageTs`) and release it in a `finally` that runs only after the turn settles (`return await deps.withThreadLock(...)`, not a bare `return`, since a `finally` around an un-awaited returned promise runs before it settles); extend `src/slack/handlers/core.test.ts` with the indicator module mocked to assert a hold for `threadReply`, `mentions` and agent `directMessages`, none for `reactions`, `scheduled`, `autoRespond`, `channelReply` or a quiesced turn, and a release on answer, skip, error and a message pushed into a live run, with a test that a still-pending `executeAndDeliver` has not been followed by `release()`.
- [x] 3.2 In `executeAndDeliver` (`src/slack/handlers/handlerResponse.ts`), hold for the run when `isWorkingStatusSurface(sessionInfo.triggerType, dmType)` is true (root `sessionInfo.channelId` / `sessionInfo.threadTs`) and release it in a `finally`; extend `src/slack/handlers/handlerResponse.test.ts` with the module mocked to assert a hold and release for a covered session (including on error) and none for an uncovered one, so Retry, choice and follow-up button turns get the indicator.
- [x] 3.3 In the thread branch of `resolveAutoRespondContext` (`src/slack/handlers/autoRespond.ts`), take a hold after the engaged-session guards and right before the context fetch, release it on every non-respond outcome, and return it as `workingHold` on a respond outcome; in `handleAutoRespondMessageEvent`, drop the message when `workingHold.stopRequested` is set, else call `respond()`, releasing the hold in a `finally` (design decision 2). Extend `src/slack/handlers/autoRespond.test.ts` with the module mocked to assert: no hold for a thread without an engaged session or at level `always`, a hold spanning pre-analysis, release on skip, stop, pre-analysis failure and disengage-during-pre-analysis, the hold returned on respond and released after `respond()`, and that a stop during pre-analysis prevents `processMessage`.
- [x] 3.4 Remove the `assistant.threads.setStatus` calls from `agentTurnHooks` (`src/slack/handlers/agent.ts`), keeping the title; update its doc comment and `src/slack/handlers/agent.test.ts` to assert the hooks make no status call and still set the title on the opening turn.

- [x] 3.5 Default `deferProgress` to deferral on covered surfaces: in `processMessage`, `params.deferProgress ?? (isProactiveTrigger(triggerType) || isWorkingStatusSurface(triggerType, dmType))`; in `executeAndDeliver`, `params.deferProgress ?? workingHold !== undefined`; extend `core.test.ts` and `handlerResponse.test.ts` to assert deferral on covered surfaces, none on uncovered ones, and that an explicit `deferProgress` wins.

## 4. Stop button

- [x] 4.1 Create `src/slack/handlers/agentSessionStopped.ts` registering `app.event("agent_session_stopped")` per design decision 4 (`requestStop`, then stop the thread's running run with reason "stopped via Slack stop button"; no direct status call; never `stopThread`), wire it in `src/slack/app.ts`, and add `src/slack/handlers/agentSessionStopped.test.ts` (`createSlackAppMock()`, run registry and indicator mocked) covering stop during a run, during pre-analysis, with nothing running, and that attention level, channel conversations, queued turns and a running worker-side change (`activeChange.handle`) are untouched.
- [x] 4.2 Add `agent_session_stopped` to `CORE_EVENTS` in `src/slack/requiredScopes.ts`, widening the local `ManifestEvent` type, and cast `events as ManifestBotEvents` at the `bot_events` assignment in `scripts/generate-manifest.ts` (mirroring its `scopes as ManifestBotScopes`); verify `npm run typecheck:scripts` passes; update `src/slack/requiredScopes.test.ts` and `scripts/generate-manifest.test.ts`, and verify `npx tsx scripts/generate-manifest.ts` lists the event under `bot_events`.

## 5. Documentation

- [x] 5.1 Document the working indicator and Stop button in `CLAUDE.md` (a short paragraph next to "Quiet proactive presence": surfaces, hold rule, keepalive, Stop = cancel only, manifest re-upload) and update the agent-mode DM description to say status comes from the indicator; verify the text matches the specs.

## 6. Integration checks

- [x] 6.1 Run `npm run check` and verify it passes.
- [x] 6.2 Run `openspec validate thread-working-status --strict` and verify it passes.

## Workflow follow-up

- Deploy through the coordinator, regenerate the manifest and re-upload it in the Slack app settings (no reinstall).
- User check on prod: indicator during a skipped and a responded thread message, indicator under an open task card, Stop during a run and during pre-analysis, agent DM indicator, and whether `processing` outlives two minutes without the keepalive.
- Archive the change with its implementation commit.
