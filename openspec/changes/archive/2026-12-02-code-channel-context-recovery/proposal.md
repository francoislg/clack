# Proposal

## Why

Every action in a code channel works only while the channel's change is held in memory. That record disappears when a run fails before it starts (a workspace acquire error), when Clack restarts mid-run, or when a first run is stopped, even though the channel still knows its repository, branch, description, plan and PR. From then on the channel is stuck: a request posted there answers "this channel has no active change", the recovery buttons answer "no active change found", and asking again from the origin thread posts a note and runs nothing.

## What Changes

- A code channel resolves its change from its own context: the change in memory when there is one; otherwise the branch's persisted change state, restored into memory under the channel's front session, with the PR from the channel record.
- A dev+ request posted in a code channel (or forwarded to it from the origin thread, `/rebase`, `/reviews` or a plan step) always reaches work:
  - a live run takes it, as today;
  - a change with an open PR starts an update run, as today;
  - a failed change resumes with the request as Continue instructions;
  - a stopped change, or a channel with no change left at all, starts a fresh run on the channel's branch from the channel's context: its repository and branch, the request, the plan canvas's current plan, the branch's remote head when it has been pushed, and the PR when one exists.
- The recovery buttons (Continue, Start over, Discard) and the `/done` confirm button in a code channel find the channel's front session, as merge and close already do, and work on a change resolved from the channel's context.
- A request from the origin thread for a branch whose channel is open no longer leaves only a note in the channel: it starts work like a request posted in the channel.
- When a change's workspace cannot be acquired, the error is written to its execution log, its persisted state becomes `failed` instead of staying `executing`, and a worker it was already handed is released.
- Plugin requesters (such as the idler) never resume or restart a channel's change: they keep getting `refused` when the change failed, was stopped or is gone.
- Stop in a code channel with nothing running tells the person who stopped it so, instead of doing nothing silently.
- A queued recording keeps checking out its branch from the remote head instead of from the default branch.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `code-channels`: forwarding to an idle, failed, stopped or missing change; plugin requests stay refused for those; recovery and done buttons in a code channel; requests from the origin thread for an open channel; Stop feedback when nothing runs.
- `changes-workflow`: a workspace acquire failure is logged and persisted as `failed`.
- `worker-pool`: a queued request keeps its remote-head checkout option.

## Impact

- `src/codeChannels/`: new channel-change resolver; `run.ts` (`forwardToCodeChannelWorker`, fresh-start path), `start.ts` (`forwardToOpenChannel`), `stopPipeline` use for code channels.
- `src/slack/handlers/changeThreadActions.ts`: recovery handler session lookup.
- `src/slack/handlers/agentSessionStopped.ts`: nothing-running notice.
- `src/changes/workflow.ts`: acquire-failure catch; `src/changes/activeState.ts` / `persistence.ts` reused for rehydration.
- `src/workers/queue.ts`, `reusablePool.ts`: queue entries carry `resumeRemoteBranch`.
- `src/tools/codeChannel/forwardToWorker.ts`, `src/codeChannels/forwardNotice.ts`, `contextActions.ts`, `stepsListener.ts`: the new forward outcome.
- No config, manifest or scope change.
