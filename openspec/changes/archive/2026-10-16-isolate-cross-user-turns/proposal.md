## Why

Several paths let one user act inside another user's context:
- A message or edit from user B is pushed into user A's live run and runs with A's identity, role and access.
- A shared cron job that B rewrites still executes as its creator A, and run-now runs as A with A's channel grants.
- Any member can read the raw tool calls of another user's public-channel session through `find_session_transcript`, and the privately delivered answer of a reaction session.
- After A reacts in a thread, B's reply, mention or reaction there resumes A's private reaction session, and a reply or mention answers publicly.

All of these exist today. Once credentials are per user, they become a direct path to someone else's data.

## What Changes

- A live run records its requester (the current turn's user) and only accepts that user's messages and edits. Other users' messages queue per thread, one entry per author, capped at 10 authors, and each starts as its own turn when the run ends.
- A job's `createdBy` follows whoever changes its prompt or channel, with its access grant recomputed for that user and the edit refused when they're denied. Run-now runs as the clicker, using the job's grant only when the clicker is its owner.
- Every Home Tab job action (open, edit, toggle, run-now, delete) checks permissions server-side like its MCP twin; a shared-job editor can no longer delete through the modal.
- `find_session_transcript` returns tool names only to non-owners; it and `find_recent_interactions` return reaction sessions to their owner only.
- A reaction session is resumed by a thread lookup only for its owner; anyone else's turn in that thread starts its own session.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `active-runs-registry`: live runs accept input only from their requester; other users' messages queue as their own turns.
- `auto-respond`: thread auto-respond queues non-requester replies and ignores another user's reaction session.
- `cron-messages`: a job's identity follows its last definer; run-now runs as the clicker; the Home Tab checks permissions.
- `session-transcript-tool`: tool calls are hidden from non-owners; reaction sessions are owner-only.
- `find-recent-interactions`: reaction sessions are owner-only.
- `slack-reaction-trigger`: reaction sessions are resumed only by their owner.

## Impact

- `src/slack/activeRuns.ts`, `src/claude/index.ts` (`registerActiveRun`), `src/slack/handlers/core.ts` (push gate, queue, `setupSession`), `src/sessions.ts` (`createSession` option to skip the thread index), `src/slack/handlers/messageChanged.ts`, `src/slack/handlers/autoRespond.ts`, `src/i18n/strings/en.ts` / `fr.ts` (busy and ownership notices)
- `src/tools/actions/updateScheduledMessage.ts`, `src/tools/actions/runScheduledMessageNow.ts`, `src/cronScheduler.ts`, `src/slack/handlers/homeTab.ts`
- `src/tools/query/findSessionTranscript.ts`, `src/tools/query/findRecentInteractions.ts`, `src/slack/handlers/mention.ts` (`liftStopForTurn`)
- Behavior change: in a busy thread, a second user waits for the first run instead of steering it; other users' replies in a reaction's thread no longer auto-engage.
