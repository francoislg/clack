## 1. Live runs

- [x] 1.1 Record the requester on active runs: a `requester` on `register` / the run entry in `src/slack/activeRuns.ts`, passed from `registerActiveRun` in `src/claude/index.ts` as the turn's `ctx.userId` (not `session.userId`); expose it from `getForChannelMessage`; tests
- [x] 1.2 Per-thread queue for other users' messages in `src/slack/activeRuns.ts`: one entry per author in arrival order (a second message from a queued author appends to its entry), cap 10 authors, drained when the run ends or is cancelled; unit tests for append-per-author, ordering, cap and drain
- [x] 1.3 In `processMessage` (`src/slack/handlers/core.ts`), push only the requester's messages; queue others with the queued-followup reaction; start each drained entry as a normal turn by its author; on overflow, post an ephemeral busy notice (`t()` key in `en.ts` + `fr.ts`); tests for same-user, other-user, cancel, run-ended-in-between and overflow
- [x] 1.4 Push only the requester's edits into a live run (`src/slack/handlers/messageChanged.ts`); tests for requester and other-user edits
- [x] 1.5 Thread auto-respond's active-run gate (`src/slack/handlers/autoRespond.ts`): for a non-requester, an `append` verdict queues instead of pushing (adjust the active-run prompt wording if it promises a push); tests

## 2. Scheduled jobs

- [x] 2.1 Re-bind `createdBy` and recompute `accessGranted` (through `checkConversationAccess`, against the job's resulting channel, even on a prompt-only edit) when a non-creator changes the prompt or channel, in `updateScheduledMessage.ts` and the Home Tab edit-modal submission (`src/slack/handlers/homeTab.ts`); refuse on denial; schedule, name and enabled-only edits keep `createdBy`; tests including admin-on-private and channelless jobs
- [x] 2.2 Tell the editor they now own the job: a field in the `update_scheduled_message` result, and a Home Tab confirmation (`t()` keys, en + fr); show the owner on shared job rows to every viewer; tests
- [x] 2.3 Run-now as the clicker: an actor override on `runJobNow` → `executeDynamicJob` (`src/cronScheduler.ts`) used instead of `resolveJobActor(job)`; the job's `accessGranted` only when the clicker is `createdBy`, else the clicker's own channel check (refuse on denial); wire `runScheduledMessageNow.ts` and the Home Tab `cron_run_job:` action; tests
- [x] 2.4 Add server-side checks to every Home Tab job action in `src/slack/handlers/homeTab.ts`, mirroring the MCP tools: `cron_edit_job:` (modal open) `canViewFull`; `cron_edit_job_modal` submission, `cron_toggle_job:` and `cron_run_job:` `canViewFull` + `canEdit`; `cron_delete_job:` `canDelete`; the ephemeral refusal and the modal error use new `t()` keys (en + fr); tests for stale submissions by unauthorized users

## 3. Transcript privacy

- [x] 3.1 In `src/tools/query/findSessionTranscript.ts`, reduce `toolCalls` to `{ tool, timestamp }` for non-owners and treat reaction sessions as owner-only; tests for owner, non-owner, and a reaction session in a public channel
- [x] 3.2 In `src/tools/query/findRecentInteractions.ts` (`isVisible`), treat reaction sessions as owner-only, before keyword matching; tests for listing and keyword search by a non-owner

## 4. Reaction sessions (F10)

- [x] 4.1 In `src/sessions.ts`, add a `threadIndexed: false` option to `createSession` that persists the flag and skips `threadIndex.set`; make `findSessionByThread`'s disk scan, `getSession`'s index side effect and `updateSessionUnlocked`'s `responseTs` indexing skip flagged sessions; make `deleteSession` drop a thread-index entry only when it points at the deleted session; tests including the post-restart (empty index) lookup and deleting a flagged sibling
- [x] 4.2 In `setupSession` (`src/slack/handlers/core.ts`), ignore a thread-looked-up session with `triggerType: "reactions"` when the turn's user is not its owner, and create the new session with `threadIndexed: false`; tests for another user's mention and reaction, and the owner's mention
- [x] 4.3 In `resolveAutoRespondContext` (`src/slack/handlers/autoRespond.ts`), treat another user's reaction session as no session; test
- [x] 4.4 In `liftStopForTurn` (`src/slack/handlers/mention.ts`), skip a `triggerType: "reactions"` session not owned by the mentioning user; tests for that case and for another user's mention still lifting a stopped non-reaction thread

## 5. Verification

- [x] 5.1 Run `npx tsc --noEmit`, `npx oxlint`, `npx oxfmt --check` and `npm test`
- [x] 5.2 Update CLAUDE.md where it describes queued follow-ups and schedule grants
- [ ] 5.3 Ask the coordinator for a live check: two users in one busy thread; a shared job edited and run by a second user; a mention by a second user in a reacted thread
