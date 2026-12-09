## Context

A code channel opens only through `startInCodeChannel` (`src/codeChannels/start.ts`), called by the change-action handler (`src/slack/handlers/changeAction.ts`) when a staged `propose_change` intent is accepted. After `openCodeChannel` it always calls `runCodeChannelStart`, so the change's description becomes the first worker task. Opening a channel on an existing PR with no work to do therefore runs a worker for nothing.

Several channel paths already handle a channel whose change is gone:

- `resolveChannelChange` (`src/codeChannels/channelChange.ts`) returns "no change" when nothing is in memory or persisted.
- `startFreshInCodeChannel` (`src/codeChannels/run.ts`) starts a run on the channel's branch from the plan canvas, the branch's remote head when pushed (otherwise the default branch), and the branch's open PR or the channel's recorded PR.
- `/done` with no change left archives the channel.

What is missing is a way to reach that state on purpose, and the parts that still assume a change exists: the context bar, `/progress`, the channel status and the completion monitor, which only looks at changes in `pr_created`.

A separate defect surfaces on the same path. When a run succeeds and the change already has a PR, `startChangeWorkflow` returns success without setting the change's status (`src/changes/workflow.ts`, the `updatedSession.activeChange.prUrl` branch). It relies on `ensure_pr` having set `pr_created`. A run on an existing PR that never calls `ensure_pr` leaves the change `executing`, and `isWorkerBusy` then reports the channel busy indefinitely.

## Goals / Non-Goals

**Goals:**

- Open a code channel on an existing PR, an existing branch, or an idea (repository plus a new branch name) without starting a worker.
- Attach a work session later: explicitly (Start work, `/start`) or through a forwarded work request.
- End a work session and keep the channel (`/release`).
- Show the right actions for a channel with and without a work session.
- Archive a channel without a work session when its PR merges or closes.

**Non-Goals:**

- Channels without a repository. The registry key, repo access thresholds and the Home tab all depend on a repository.
- Changing how a channel with a work session behaves: forwarding, recovery buttons, recordings and merge/close confirmation stay as specified.
- Opening a code channel when code channels are disabled. `open_code_channel` is not offered then.
- Renaming an idea channel's branch after it opens.

## Decisions

### A work session is the channel's change; "no session" is the absence of one

There is no new persisted entity. A channel "has a work session" when `resolveChannelChange` returns a change that is not `completed`. A channel opened with `open_code_channel` simply has no change. Release completes the change, which returns the channel to the same state.

*Alternative considered:* a `phase` field on the registry entry (`idle` / `working`). Rejected: it would duplicate the change's status and drift from it on restart; the resolver already answers the question.

### `open_code_channel` stages an open-only change intent

The tool validates its arguments and stages a `change` intent marked `openOnly`, the same way `kind: "test"` marks a tester run. `submit_response`'s existing `change` action renders it as a button (the tool tells Claude to label it "Open channel"). The change-action handler routes an `openOnly` intent to a new `openCodeChannelOnly` in `start.ts`. That function shares the find-or-open chain (`serializeForBranch`) and PR lookup with `startInCodeChannel`, and stops after the PR stage.

- **Arguments:** `repo`, `branch`, `description`, optional `plan`, and `existing_branch`.
  - With `existing_branch`, the branch must be on the remote (checked through GitHub), skips the naming convention, and its open PR is reported. The PR becomes the channel's PR when it opens.
  - Without it, the branch is a new one under the `clack/{type}/{name}` convention, and nothing is pushed. This is an idea channel.
  - A `plan` becomes the plan canvas.
- **Description:** what the channel is for. It is the kickoff text, never a worker task.
- **An already-open channel:** the tool reports that channel instead of staging, so Claude links it.
- **On click:** with code channels off, or when opening fails, the origin thread gets a notice; nothing runs in the thread, since there is no task.

*Alternative considered:* a new intent type and `submit_response` action. Rejected: the `change` ref action, its ref store and its handler already carry everything needed, and `kind` set the precedent for variants.

*Alternative considered:* a mode on `propose_change` (`task` optional). Rejected: that tool's name and description steer Claude to phrase a task. A separate tool keeps "open a place" and "do work" apart in Claude's choices.

*Alternative considered:* open directly with no button. Rejected for consistency: query tools stage intents that a human clicks rather than act on Slack themselves, and the clicked message gives the channel its origin.

### Starting work reuses the fresh-run path

- **Start work** (context-bar action, arriving as `/start`) and `/start [task]` call `startFreshInCodeChannel`. The task is the command text when given, otherwise the plan canvas content. Without either, the clicker gets an ephemeral prompt to describe the work, and nothing starts.
- A forwarded work request already reaches `startFreshInCodeChannel` when the channel has no change.
- **Gates:** both forms use the forward gate (dev+ with write access, or a helper) and the channel launch claim (`claimChannelLaunch`), so concurrent starts behave as they do today.

### Context bar by session and PR

- **No session, no PR:** the change item and **Start work**.
- **No session, with a PR:** the change item, the PR link, **Rebase**, **Read reviews** and **Test**. Rebase and Read reviews forward like today; with no session they start a fresh run, which attaches one. Start work is not shown, since that would make six items and Slack keeps five; `/start` remains available.
- **Session attached:** the bar is unchanged from today.

### `/release` ends the session, not the channel

- **Refuses** while a run, recording or launch is live, and when the worker's worktree has uncommitted tracked changes or commits not on the remote branch. These checks reuse the dirty check from `src/workers/quarantine.ts` plus `rev-list origin/<branch>..HEAD`.
- **Otherwise** it marks the change `completed`, releases the worker through the pool (`markChangeDone`'s release path, without archiving), sets the no-session bar and posts a line in the channel.
- **Access:** dev+ with write access, like `/done`.

### Completion monitor covers channels without a session

The monitor's code-channel pass also walks open registry entries that have a recorded `prUrl` and no live or persisted change (or a `completed` one). When that PR is merged or closed, the channel archives with the matching outcome. The existing per-change pass keeps handling channels with a session, so a channel is never archived twice; the archive claim (`claimCodeChannelArchive`) already guards double archives.

### Settle the status after a successful run with a PR

In the success-with-PR branch of `startChangeWorkflow`, set the change to `pr_created` before returning, whether or not this run called `ensure_pr`.

## Risks / Trade-offs

- **[Risk]** Claude picks `open_code_channel` when the user wanted work done ("open a channel and fix X"). → **Mitigation:** both tool descriptions state the split: `propose_change` when there is a task, `open_code_channel` only for a place with no task yet. The channel's triage forwards the first work message anyway, so the cost of a wrong pick is one extra message.
- **[Risk]** `/release` on a workspace with local-only work would lose it. → **Mitigation:** refuse on dirty tracked files or unpushed commits, and name them in the refusal.
- **[Risk]** An idea channel's branch name collides with a branch created elsewhere before the first push. → **Mitigation:** the first run's fresh-run path resumes the remote head when the branch exists, so it builds on that branch rather than overwriting it. The kickoff names the branch, so a collision is visible.
- **[Trade-off]** With a PR and no session, Start work is reachable only through `/start` or a message, because of Slack's five-item bar limit.

## Migration Plan

No data migration. Existing channels all have a change (or none, which the new code already handles). New slash commands reach existing channels through `reregisterOpenCodeChannelCommands` at boot. Rollback means removing the tool and commands; channels opened without a session behave like a channel whose change was cleared.

## Open Questions

- Should an idea channel without a plan get a plan canvas seeded from its description, so the team has somewhere to write before work starts? The default here is no canvas until a plan exists.
