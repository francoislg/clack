# Design

## Context

- **The change's session.** A code channel's change lives under `entry.frontSessionId`. Its `ActiveChangeState` (`src/changes/activeState.ts`) is keyed by that id.
- **Worker runs** go through `runInChannel` (`src/codeChannels/run.ts`), which holds the channel status, posts the result, sets the PR stage and refreshes the diff.
- **Tester runs.** A tester run is `startChangeWorkflow` with `plan.kind: "test"` (`src/changes/workflow.ts`):
  - it takes a tester slot;
  - it acquires a worker through `acquireWithStaleClaimFallback(repo, branch, sessionId, …)`;
  - it sets an active change of kind `test` for its own session id;
  - it ends in `settleTestResult`, which calls `pool.release(worker, "discarded")`. That sets the worker idle and clears its claim, but leaves the branch checked out.
- **Worker claims.** After a front-session run, the reusable pool keeps the worker `busy`, with `claimedBy = frontSessionId`. `acquire(repo, branch, X)` returns that worker only when `X === claimedBy`; otherwise it throws `AlreadyInFlight`.
- **Where videos go.** `record_and_upload` posts to the run's `channelId` / `threadTs`.
- **Stop.** Stop in a code channel calls `stopSessionWorker(entry.frontSessionId, …)`.
- **Context bar.** It is set with `agents.conversations.setProperties`. The bar is replaced in full on every call, holds at most 5 items (Slack keeps the first 5 and warns), and refuses a label over 128 characters (`invalid_arguments`). The valid icons are `branch`, `folder`, `hierarchy`, `life-ring`, `link`, `globe`, `terminal`, `code`, `search` and `lock`. These were verified live and in the docs.
- **Agent commands** are registered only when a channel opens (`open.ts`).

## Goals / Non-Goals

**Goals:**
- Recording reuses the tester run unchanged: same toolbelt, slot, teardown and deliverable gate.
- The channel's change never sees the recording in its own state, and keeps its worker.

**Non-Goals:**
- Recording while the worker runs. The request waits for the run instead.
- More than one pending request per channel.
- Recording before a PR exists.
- Keeping a pending request across a restart. A deploy waits for idle and then drains, so a run that a restart cuts off ends as a failure, which drops the request anyway.

## Decisions

**1. A separate active-change session that borrows the front change's worker claim.**
- The recording's active change lives under `<frontSessionId>:record`, so the front change's `prUrl`, `sdkSessionId` and status stay untouched.
- A new `StartChangeOptions.claimAs` names the session id used for `pool.acquire`, which is `frontSessionId`. The pool then hands over the worker the front change already holds. If the idle sweep released it, the pool claims it again for the front change.
- `settleTestResult` skips `pool.release` when `claimAs` is set. The worker stays claimed by the front change, still on the branch. It also leaves the front change's `worktree` alone.
- Alternatives:
  - Acquiring under the recording's own id throws `AlreadyInFlight` against the front change's claim, so it fails.
  - Running under `frontSessionId` overwrites the front change with a terminal `kind: "test"` change, which breaks every later follow-up.
  - Detaching a second worker at `origin/<branch>` is not needed now that a recording runs only while the worker is idle.

**1b. Tester runs are not saved on disk.**
- A change session's state is saved per branch: `worktree-sessions/<branch>/state.json`, through `setActiveChange`, `updateActiveChangeStatus` and adoption. A tester run on a branch whose change is still alive would overwrite that change's saved state, and after a restart the change would come back as a finished test.
- A change of kind `test` therefore keeps its execution-log lines but never writes or removes that folder. Tester runs are terminal and never resumed, so nothing is lost. This also fixes the same overwrite for tester runs started from a thread.

**2. Delivery through the code-channel run wrapper.**
- A recording calls the tester through `runInChannel`, using the code channel's sink and `request.channel = entry.channelId` with no `threadTs`. The videos and the result post top-level, and the channel status shows that Clack is working.
- A recording skips the parts of the wrapper that only make sense for front-session runs: `setPrStage` and the pending-request check.

**3. The context bar follows the run state.**
- `views.ts` builds three bars:
  - `idleBar(repo, branch, prUrl?)`: the merged item, plus the PR link and the three actions once a PR exists;
  - `runningBar(repo, branch, prUrl?)`: the merged item and the PR link, with no action;
  - `archivedContextBar`: the merged item and the PR link.
- `runInChannel` sets the running bar before the run and the idle bar in its `finally`. The PR URL comes from the fresh registry entry, so a PR opened during the run shows up. That replaces `setPrStage`'s bar update; `setPrStage` keeps its other work.
- Merged label: `` `${repo} · ${branch}` ``, cut to 127 characters plus `…` when it is longer than 128. Icons: `branch` for the merged item, `globe` for Record.
- Alternative: keep separate repo and branch items. Rejected, because six items exceed Slack's cap of five.

**4. The pending request is in memory.**
- A `Map<channelId, { text?, requesterId }>` in the recording module. `runInChannel` reads it after a front-session run:
  - success: clear the request and start the recording;
  - failure or cancel: clear the request and post the "ask again" notice.
- See Non-Goals for restarts.

**5. Busy state while recording.**
- An in-memory set of channel ids with a live recording.
- `forwardToCodeChannelWorker` returns a new `"recording"` outcome when the channel is in the set, and every caller maps that outcome to the "a recording is running" notice.
- `requestRecording` returns `recording` in the same case.
- Stop: for a code channel, `agentSessionStopped` also calls `stopSessionWorker("<frontSessionId>:record", …)`.

**6. One entry point for requests.** `requestRecording(client, entry, requesterId, text?)` is shared by `/record`, the Record click (which arrives as the `/record` command) and the `request_recording` tool.
- It checks, in order: dev+, `tester.enabled`, PR exists, a recording already running.
- It then queues the request when the front session is busy (it has a handle, or a busy status), and otherwise starts the recording.
- Its outcomes are `started | queued | recording | refused_role | tester_disabled | no_pr`.

**7. Registering commands again at boot.** After Slack connects, the system calls `setCommands` with the full set for every open code channel. A failure is logged and never blocks boot.

## Risks / Trade-offs

- [A run starts between `requestRecording`'s busy check and the tester's acquire] → Both run in the same process, and the recording marks the channel busy before awaiting anything. The front run then sees `"recording"` and refuses.
- [A slot-busy refusal after the run ends] → The channel gets the "tester busy" notice, and the request is dropped.
- [Merging repo and branch shortens what the bar shows for very long branch names] → Measured live: a 65-character label left all four other items at full width.

## Migration Plan

- No data migration.
- Deploy. The boot pass adds `/record` to every open channel, and each channel's bar switches to the merged layout on its next run.
- Rollback: an older build sets the old bar on its next run.
