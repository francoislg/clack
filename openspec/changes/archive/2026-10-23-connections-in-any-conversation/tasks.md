# Tasks

## 1. Grants without contexts

- [x] 1.1 In `src/connections/store.ts`, read `contexts` as an optional `z.array(z.string())`; in `src/connections/oauth.ts`, stop writing it; verify store tests parse a grant with `["dm"]`, with `["dm", "channel"]` and without the field without a mismatch, and an oauth test asserts a new grant has no `contexts`
- [x] 1.2 Drop the conversation parameter from `isConnectionUsable` (`src/connections/gate.ts`) and update both callers (`resolveTurnConnections`, `src/connections/fetch.ts`); verify `gate.test.ts` no longer exercises contexts and a `["dm"]` grant is usable
- [x] 1.3 Update the `TurnContext` doc comment and `RegisterToolOptions.requires` comment in `src/plugins-sdk/sdk.ts` (conversation is informational; tools are registered for addressed turns); verify `npm run typecheck` passes

## 2. One access-grant list

- [x] 2.1 Create `src/accessGrants.ts` with `src/accessGrants.test.ts`: the `AccessGrant` union, a permissive reader (entries, legacy `string[]` with `F…` → `slackFile`, else `slackConversation`; malformed → `[]`), `addAccessGrant` (one entry per kind+id or feature+id; keeps the grantor unless told to replace an unusable one) and lookups (`hasSlackGrant`, `connectionGrantsFor(feature)`); verify the test file covers each rule
- [x] 2.2 Replace `SessionContext.accessGranted` with `accessGrants` in `src/sessions.ts` (reader also accepts the legacy key) and move `src/slack/requesterAccess.ts` (record Slack entries with `grantedBy`/`grantedAt`, check only Slack entries), `src/slack/requesterAccess.testHelpers.ts`, `src/slack/handlers/core.ts` (`ProcessMessageParams.accessGrants`) and `src/investigations/engine.ts` (fork copies Slack entries only); verify `npm run test:related -- src/sessions.ts src/slack/requesterAccess.ts src/investigations/engine.ts` passes, with tests for a legacy session and a fork leaving a connection entry behind
- [x] 2.3 Replace `CronJob.accessGranted` with `accessGrants` in `src/cronJobs.ts` (reader accepts the legacy key) and move `src/cronScheduler.ts` (`RunNowGrant`, `executeDynamicJob`, run-now override), `src/tools/actions/createScheduledMessage.ts`, `src/tools/actions/updateScheduledMessage.ts` and `src/slack/handlers/homeTab.ts`; verify `npm run test:related` over those files passes, with a test loading a legacy job, and `grep -rn accessGranted src` returns nothing outside the legacy readers

## 3. Addressed-turn gate

- [x] 3.1 Add `isSlackUserId` in a new `src/slack/slackIds.ts` with `src/slack/slackIds.test.ts`, and `isAddressedTrigger` beside `isProactiveTrigger` in `src/changes/types.ts` (membership in an `ADDRESSED_TRIGGERS` set: `directMessages`, `mentions`, `reactions`, `threadReply`) with a test; verify both pass
- [x] 3.2 Add `addressed?: boolean` to `ProcessMessageParams` and `AskClaudeOptions`; `processMessage` computes `params.addressed ?? isAddressedTrigger(triggerType)` and passes it to `resolveTurnConnections` and `askClaude`; `runInvestigationRound` passes `addressed: false`; verify core and engine unit tests assert the value for a `threadReply`, an `autoRespond`, a queued turn and an investigation round
- [x] 3.3 In `src/tools/pluginConnectionGate.ts`: add `addressed` and `accessGrants` to `TurnConnectionInput` (passed from `processMessage` and the `buildQuerySetup` fallback in `src/claude/index.ts`); `hasRequester` also requires `isSlackUserId`; add `addressed` and `sharedResources` to `TurnConnectionAccess`; resolve full features only for addressed turns and `sharedResources` from connection entries whose grantor's grant is usable; verify unit tests per trigger, for a synthetic user id, and for usable, expired and missing grantors
- [x] 3.4 Rewrite `connectionToolVerdict` per design decision 5 (branching on `access.addressed`) and set `addressed: true` in `everyConnectionFeatureAccess`; verify unit tests per branch and that `src/tools/servedToolSchemas.integration.test.ts` still serves every connection tool

## 4. Shared resources

- [x] 4.1 Add `shareInThread?: { resourceArg; resourceId }` to `requires.connection` in `src/plugins-sdk/sdk.ts`, carried onto `RegisteredTool.requiresConnection` by `src/plugins-sdk/internal/factory.ts`; verify a factory test that the option reaches the registered tool
- [x] 4.2 Add `grantUserId` to `CallContextEntry` (`src/connections/callContext.ts`, defaulting to `requesterId`) and use it in `src/connections/fetch.ts` to load the grant; verify fetch tests that a shared call sends the grantor's token and a normal call the requester's
- [x] 4.3 In `src/tools/server.ts`, for a shareable tool: in full mode route a shared id to its grantor and record a successful own-grant read with `addAccessGrant` (via a session helper under the session lock); in shared mode register the same tool definition with the resource ids appended to its description, with the routing above deciding every call in one place (refusing an id with no grant before the handler), and replace the unaddressed note per design decision 5; verify server unit tests for record, no record on error, no record on a routed read, shared-mode refusal, grantor routing, and stub + shared tool together
- [x] 4.4 Declare `shareInThread: { resourceArg: "doc", resourceId: parseDocId }` on `read_doc` in `src/plugins/google/index.ts`, and update the google tool descriptions (no DM-only wording; outside a DM quote only what answers the question); verify `src/plugins/google` tests pass

## 5. Private conversations and transcripts

- [x] 5.1 Add `privateConversations: { userId, sdkSessionId?, lastSeenThreadTs? }[]` to `SessionContext` with a permissive reader and an update helper writing one owner's entry under the session lock; verify sessions tests for a legacy file and an update leaving other entries untouched
- [x] 5.2 Add `selectConversation` in a new `src/claude/privateConversations.ts` (design decision 4) with `src/claude/privateConversations.test.ts` covering every private-conversation scenario of the session-management delta; verify it passes
- [x] 5.3 Pass `forkSession` through `clackSession` (`src/claude/query.ts`) when asked, keeping the resume-missing fallback; verify query unit tests with the SDK `query` mocked
- [x] 5.4 Use `selectConversation` in `askClaude` (`src/claude/index.ts`): resume id, fork flag, `onSessionId`, post-turn `lastSeenThreadTs` and the resume-missing clear target the chosen conversation; `src/claude/promptBuilder.ts` uses its `lastSeenThreadTs`; verify unit tests that a connected turn never writes the shared `sdkSessionId` and another user's turn never resumes a private one
- [x] 5.5 Record `requesterId` on assistant turns (`src/sessions.ts` message type and the turn-finalization write in `src/slack/handlers/core.ts`), and in `src/tools/query/findSessionTranscript.ts` reduce connection-gated tool calls to `{ tool, timestamp }` for anyone but that turn's requester; verify unit tests for the session owner, the requester (non-owner) and a legacy turn, and an engine test that an investigation fork carries no `privateConversations`

## 5b. Connection diagnostics

- [x] 5b.1 `isConnectionUsable` returns a reason (`usable`, `not_connected`, `expired`, `feature_not_granted`, `missing_scope`); `resolveTurnConnections` keeps the requester's reason per feature and every shared entry with its grantor's usability; the connect stub message names the reason; the shared-mode refusal names shared resources whose grantor is unusable, with the grantor; verify gate and server unit tests per reason
- [x] 5b.2 Persist a `connections` record on each assistant turn (`addressed`, per-feature `{ outcome, reason }`, shared resources `{ feature, id, grantedBy, usable }`), read permissively; verify handlerResponse/sessions tests and that no token or result text is stored

## 6. Docs and specs

- [x] 6.1 Update `docs/plugin-connections.md` (addressed turns, stub, note, `shareInThread`, access grants, private conversations, no `contexts`), `docs/google-plugin.md`, and the "User connections" and "Requester access" sections of `CLAUDE.md` (`accessGrants`); update the Purpose lines of `openspec/specs/user-connections/spec.md` and `openspec/specs/plugin-connections/spec.md`; verify `grep -n "direct message\|DM\|contexts\|accessGranted"` over those files shows no stale wording

## 7. Integration

- [x] 7.1 Add `src/claude/privateConversations.integration.test.ts`: two requesters in one thread with the SDK boundary mocked; A reads a Doc (branch, connection grant recorded), B's next turn resumes the shared conversation, carries no A tool result, and gets `read_doc` in shared mode for that Doc only, read with A's grant; verify it passes
- [x] 7.2 Run `npm run check` and verify it passes
- [x] 7.3 Run `openspec validate connections-in-any-conversation --strict` and verify it passes

## Workflow follow-up

- Live test on prod after deploy: in a channel thread, user A @mentions Clack with a Doc link (read with A's grant); user B replies asking about it (re-read through A's grant) and asks for another Doc or a search (connect stub, nothing of A's).
- Archive the change with its implementation in one commit.
