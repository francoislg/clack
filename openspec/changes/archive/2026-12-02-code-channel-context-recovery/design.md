# Design

## Context

A code channel's registry entry (`src/codeChannels/registry.ts`) holds its repository, branch, channel, front session, kickoff ts, PR URL and plan canvas. The change itself lives in memory (`getActiveChange(frontSessionId)`, `src/changes/activeState.ts`) and on disk as `data/worktree-sessions/<branch>/state.json` (`readSessionState`, `src/changes/persistence.ts`).

**Where the in-memory change is lost:**
- **Failed acquire:** `runAcquiredChangeWorkflow`'s acquire catch (`src/changes/workflow.ts`, around the `create_workspace_failed` return) calls `clearActiveChange` and leaves `state.json` at `executing`.
- **Restart:** boot restore skips `failed` and `cancelled`, and marks a mid-run change with no PR `failed` on disk only.
- **Stopped first run:** it ends `cancelled`, which `handleFollowUp` refuses.

**Who depends on the in-memory change:**
- **Forwarding:** `forwardToCodeChannelWorker` (`src/codeChannels/run.ts`) answers `no_change` without it. That one function backs forwarded requests, `/rebase`, `/reviews`, plan steps and origin-thread requests (`forwardToOpenChannel` in `start.ts`).
- **Recovery and `/done` buttons:** they look the session up by thread only (`registerRecoveryActionHandler`, `changeThreadActions.ts`), so they miss a code channel's front session, whose active thread is its last reply thread.

## Goals / Non-Goals

**Goals:**
- One resolver gives every code-channel action the channel's change, from memory or from disk.
- A request posted in a code channel always leads to work while the channel is open.

**Non-Goals:**
- Changing boot restore for thread (non-channel) changes, or the thread flow's handling of a failed acquire beyond logging and persisting it.
- Resuming the worker's earlier SDK conversation after a restart (`state.json` does not store it; a restored change starts a fresh conversation, as boot restore already does).
- Inviting people to code channels.

## Decisions

### A channel-change resolver in `src/codeChannels/channelChange.ts`
`resolveChannelChange(entry): Promise<{ change: ActiveChangeState } | { heldElsewhere: true } | null>`:
1. `{ change }` from `getActiveChange(entry.frontSessionId)` when present.
2. If another session holds the branch's change in memory (`findActiveChangeByBranch`), it returns `{ heldElsewhere: true }` and restores nothing. Forwarding answers `busy` for it, and the recovery buttons answer that the change is not here. A tester run (`kind: "test"`, such as the channel's own recording) does not count: it keeps its own derived change on the branch, and forwarding already answers `recording` before resolving.
3. Otherwise `readSessionState(entry.branch)`. If it exists for `entry.repo` and its status is not `completed`, it calls `setActiveChange(frontSessionId, …, ref)` with the fields boot restore uses, then returns the change. The fields:
   - repo, branch, description, prUrl (the entry's `prUrl` wins over the persisted one);
   - startedAt, lastActivityAt, verificationAttempts;
   - the worktree from `pool.findByBranch` (detached when none);
   - the ref from the front session.

   A mid-run status (`executing`, `planning`, `reviewing`, `merging`) with no live run becomes `failed`, and that status is written back with `updateActiveChangeStatus`. A failure to write that status is logged; the restored change is still returned.
4. Otherwise `null`.

A restore that throws (unreadable state, a failed write) is logged and resolves to `null`.

**Why lazy:** resolving at action time covers every path that loses the change, including ones not yet known. Widening boot restore would only cover restarts.

### Forwarding decides the run from the resolved change
`forwardToCodeChannelWorker` resolves first, then picks the run:

| Resolved change | Action |
|---|---|
| Recording running | `recording` (unchanged) |
| Live run | join it (unchanged) |
| Busy status without a handle | `busy` (unchanged) |
| `pr_created` / idle | update run (unchanged) |
| `failed` | `runCodeChannelFollowUp(…, "continue", <request>)`: keeps the workspace's commits, and Continue already reads the persisted state for context |
| `cancelled`, or no change | new `startFresh` path |

**`startFresh`** builds a `ChangeRequest` from the requester and `entry.kickoffTs`, as `startInCodeChannel` does. Its `ChangePlan`:
- `branchName` and `targetRepo` from the entry;
- `description`: the request;
- `plan`: the plan canvas content when `entry.planCanvasId` is readable;
- `resumeRemoteBranch: true` always, so the branch's pushed commits are kept (a branch with no remote head falls back to the default branch), even when the PR lookup fails;
- `existingPrUrl`: the PR `findOpenPrForBranch` finds, else the entry's `prUrl`.

It calls `runCodeChannelStart`, tracked with `trackShutdownWork` like the update path, and returns a new `ForwardOutcome`, `started_run`. `runCodeChannelStart` gains an optional `startTs` and posts its own start message only when none is given (`startTs ?? postStartMessage(…)`), as `runCodeChannelFollowUp` does. That way the note `/rebase`, `/reviews` and plan steps post first becomes the run's start message, not a duplicate.

**Plugin requesters never continue or start fresh.** For a `failed` or `cancelled` change, or no change, they get `no_change` (`refused`), so a plugin such as the idler never restarts work on its own.

**One start per channel.** The resolve-and-start decision is guarded per channel. A module-level set marks a channel while an update, Continue or fresh run it started is in flight, and the mark clears when that run settles. A second forward that finds no live run while the mark is set answers `busy`. Once the run's change is in memory with a handle, forwards join it as usual. For a `cancelled` change, `clearActiveChange(frontSessionId)` runs first so `startChangeWorkflow` can set a new one. `no_change` remains only for a `completed` change, whose channel is archiving.

**Why Continue for `failed` rather than Start over:** a failed run usually leaves useful commits in the workspace. A person who wants to scrap them still has the Start over button.

### Recovery and done buttons use the code-channel fallback
`registerRecoveryActionHandler` uses `findFollowUpSession`, the same lookup merge and close use. When the session is a code channel's front session, it takes the channel's launch claim (`claimChannelLaunch`), refusing with the worker-busy notice when another run holds it, and releases it once the follow-up settles; it then runs `resolveChannelChange` before `triggerFollowUp`, so `session.activeChange` is populated. With no change and the `done` command, it still triggers: `handleFollowUp` answers success for `done` with no change, and `runCodeChannelFollowUp` archives.

### Origin-thread requests
`forwardToOpenChannel` (`start.ts`) treats `started_run` like `started_update`: the run posts the request as its start message, so no extra note is posted. A plugin requester hears `started` for both.

### Acquire failure is logged and persisted
In the acquire catch:
- Append the error to the execution log.
- Release a worker that was acquired before `runWorktreeSetup` failed (`deps.pool.release(worker, "discarded")`), so it isn't left claimed. Skip this when the run borrowed the worker through `claimAs`: a recording borrows the channel's worker, which stays the channel change's.
- Persist the change as `failed` with `deps.updateActiveChangeStatus(sessionId, "failed", …)` before `clearActiveChange`, as the spinoff-patch failure branch already does.
- Each of these steps has its own `try`/`catch` that logs a failure, so one failing never skips the others, and `clearActiveChange` always runs.

The thread flow still clears the in-memory change, as today.

### Stop with nothing running
`stopCodeChannelWorker` returns whether anything stopped. When neither the front session nor the recording stopped, the handler posts `stop.nothing_running` ephemerally to the user. That key already exists in both languages.

### Queued checkout mode
`QueueEntry` gains `resumeRemoteBranch?: boolean`. `enqueueAndWait` takes it from the acquire options, and `fulfillReserved` passes it to `switchBranch`. The comment there that says queued entries never resume goes away.

## Risks / Trade-offs

- **[Risk] Restoring a stale disk state onto the front session**, e.g. a change completed in another process. → Only one process runs per data directory. `completed` is never restored, and a merged or closed PR archives the channel through the monitor.
- **[Risk] A fresh start on a branch whose workspace still holds a stopped run's uncommitted edits.** → `switchBranch` keeps a same-branch workspace as is. The new run starts from that state, which is the expected continuation after Stop, and the dirty check protects other branches.
- **[Trade-off] Continue on failure starts a new SDK conversation after a restart.** The persisted description, the execution log context Continue already uses, and the workspace's commits carry the work forward.

## Migration Plan

No data or config migration. Existing `state.json` files stuck at `executing` from earlier acquire failures are restored as `failed` the first time their channel acts on them.
