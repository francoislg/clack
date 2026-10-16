## Context

Found during the `mcp-auth-flow` exploration. A session belongs to the thread; identity is resolved per turn from the triggering user (`ctx.userId = requester ?? session.userId`, `src/claude/index.ts`). Four paths break that:

| # | Path | Evidence |
|---|---|---|
| F9a | `getForChannelMessage` ignores its `_userId`; B's message is pushed into A's run via `sendUpdate` with no author attribution; edits by anyone are pushed too | `src/slack/activeRuns.ts` (`getForChannelMessage`), `src/slack/handlers/core.ts` (`existingRun.sendUpdate`), `src/slack/handlers/messageChanged.ts` |
| F9b | `editableByAnyone` jobs: an editor changes the prompt or channel, but `createdBy` never changes; run-now executes as `createdBy` (`resolveJobActor`, no override) and seeds the job's `accessGranted` | `src/tools/cronJobAccess.ts` (`canEdit`), `src/cronScheduler.ts` (`runJobNow`, `executeDynamicJob`), `src/actor.ts` |
| F5 | `find_session_transcript` returns full `toolCalls` to any member for known-public channels, including reaction sessions whose answer was delivered privately | `src/tools/query/findSessionTranscript.ts` |
| F10 | A reaction session (DM-first or ephemeral) is indexed under the origin thread and engaged by default; another user's reply, @mention or reaction there resumes the reactor's private session, and a reply or mention answers publicly | `src/sessions.ts` (`threadIndex.set` in `createSession`), `src/slack/handlers/core.ts` (`setupSession` → `findSessionByThread`), `src/slack/handlers/autoRespond.ts` (`findSession` then `isEngaged`) |

The Home Tab's `cron_edit_job_modal` submission and `cron_run_job:` action call `updateJob` / `runJobNow` with no `canEdit` check; only rendering hides the buttons.

## Goals / Non-Goals

**Goals:** a turn always runs as its own author; a job runs as the person who defined what it does; a run-now never borrows grants its clicker lacks; tool results and privately delivered answers stay with the session owner.

**Non-Goals:**
- Investigation rounds driven by others' messages, which run as `startedBy`.
- Worker follow-ups, which run as `session.userId`.
- Session-scoped Slack access grants: a queued turn by B in A's thread still sees the session's grants.
- `get_session_trace`: admin-only by design; per-user credential redaction there belongs to `add-user-connections`.
- `get_conversation_stats`: it counts every session, DM and reaction sessions included, and names top askers, but returns no message content or tool calls.

All of these are specified behavior today, and per-user credentials never apply to them (see `add-user-connections`).

## Decisions

1. **Requester on the run handle.**
   - `register` records the requester: the current turn's triggering user (`ctx.userId`), threaded from `askClaude` into `registerActiveRun` in `src/claude/index.ts`. Never `session.userId`, which stays the first user of the thread.
   - In `processMessage`, a message from the requester is pushed as today. A message from anyone else goes onto a per-thread queue, drained when the run ends or is cancelled by starting a normal turn as its author.
   - The queue holds one entry per author. A second message from an already-queued author is appended to that entry, so it becomes one turn. Entries drain in arrival order.
   - The queue is capped at 10 authors per thread. A message beyond the cap is not queued; its author gets an ephemeral notice (`t()`, en + fr) that the thread is busy.
   - The configured queued-followup reaction marks queued messages, as it does for pushed ones.
   - Edits from non-requesters are dropped for the live run; the edited message is still read as thread context on the next turn.
   - Thread auto-respond's active-run gate still returns `append` or `skip`. For a non-requester, `append` queues the message instead of pushing it.

   Alternative rejected: pushing with author attribution. The run's tools would still act with A's identity.

2. **Job identity follows its definer.**
   - A prompt or channel change by anyone other than `createdBy` (shared-job editor or admin) sets `createdBy` to the editor.
   - `accessGranted` is recomputed through `checkConversationAccess` for the editor against the job's resulting channel, even when only the prompt changed; a denial refuses the update. A channelless job gets no grant.
   - Schedule, name or enabled-only edits keep `createdBy`.
   - The `update_scheduled_message` result and the Home Tab edit flow tell the editor they now own the job.

3. **Run-now runs as the clicker.**
   - `runJobNow` takes an actor override, passed to `executeDynamicJob` in place of `resolveJobActor(job)`.
   - A system job (`createdBy: null`, plugin-managed or core) has no user to borrow from: run-now keeps its system actor and stored `accessGranted`.
   - When the clicker is `createdBy`, the job's stored `accessGranted` seeds the run. Otherwise the clicker's access to the job's channel is checked: allowed → that channel is the run's grant; denied → the run is refused.

4. **Home Tab parity.** Every Home Tab job action runs its MCP twin's check before acting: modal open `canViewFull`; edit submission, toggle and run-now `canViewFull` + `canEdit`; delete `canDelete`. Delete matters most: the modal renders Delete for every viewer who can open it, including shared-job editors whom `canDelete` refuses.

5. **Transcript privacy.**
   - A non-owner gets each message's `toolCalls` reduced to `{ tool, timestamp }`.
   - A reaction session is visible to its owner only, whatever the origin channel, in `find_session_transcript` and `find_recent_interactions` alike (both treat a known-public channel as visible, and a reaction session keeps the origin channel as `channelId`).

6. **Reaction sessions stay with the reactor.** A reaction session (`triggerType: "reactions"`) is indexed under its origin thread, and change actions and DM buttons rely on that index, so the index stays. Instead, the turn-starting lookups treat it as absent for anyone but its owner:
   - `processMessage`'s thread lookup (mentions, thread replies, other users' reactions): another user's turn starts a new session, and that session does not replace the reaction session in the thread index.
   - Thread auto-respond: another user's reply in the origin thread is handled as if the thread had no session, so it gets no response.
   - `liftStopForTurn` in `src/slack/handlers/mention.ts`: it leaves another user's reaction session's `attentionLevel` untouched. Other sessions in a shared thread keep lifting for any mentioning user.
   - The owner's own turns resume the session.

   The index is in memory and rebuilt lazily: `findSessionByThread` falls back to a disk scan matching `(channelId, threadTs)`, and `getSession` indexes every session it reads. A session created outside the index therefore persists a `threadIndexed: false` flag, and every index write (those two, plus `responseTs` indexing) skips flagged sessions, so a restart can't promote it over the reaction session. Since a thread key can now have several sessions, `deleteSession` drops an index entry only when it points at the deleted session.

   Alternative rejected: dropping reaction sessions from the thread index. `changeAction`, `changeThreadActions` and `autoExecute` resolve the session by its origin thread.

## Risks / Trade-offs

- **[Slower shared threads]** A second user waits for the first run. → Intended; the queued-followup reaction shows the message is queued.
- **[Busy threads]** More than 10 other authors during one run. → Overflow authors get an ephemeral busy notice and post again later.
- **[Job ownership surprise]** A creator loses ownership when someone else rewrites the prompt. → The editor is told; the owner is shown on the job.
- **[Reaction thread silence]** Other users' replies in a thread where someone reacted no longer auto-engage. → An @mention starts their own session; since it isn't indexed, each mention there starts fresh, with the public thread as context.
