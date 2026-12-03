# Design

## Context

See proposal.md (Why). What exists:

- `src/codeChannels/registry.ts` holds each channel's repo, branch, PR URL, `requesterId` (the owner, missing on channels opened before it was recorded), `isPrivate` and `helpers[]`. `listOpenCodeChannels()` returns the unarchived ones.
- `src/codeChannels/access.ts`: `resolveCodeChannelAccess(user, entry)` returns `dev`, `helper` or `none` for one channel. It is the rule the in-channel tools already use.
- `src/codeChannels/run.ts`: `forwardToCodeChannelWorker(client, entry, request, requesterId, startTs?)` joins a live run, starts an update, Continue or fresh run, or returns `busy` / `recording` / `no_change`. A started run posts its own start message naming the requester. `isWorkerBusy(entry)` and the `launchingChannels` set report running work; the active change's `waiting` marks a change parked for capacity; `isRecording(channelId)` marks a recording.
- `src/slack/requesterAccess.ts`: `checkConversationAccess(accessRequestFrom(ctx), channelId)` answers whether the requester can see a conversation (member of a private one), honouring `slackAccessMode`.
- Merge and close tools exist only in a run started by a confirm button (`ctx.prOutcome`, `src/tools/server.ts`), so no forwarded run can merge or close, whoever forwards it.
- `ensure_pr` uses the repository config's `branch` (default `main`) as the PR base.

## Goals / Non-Goals

**Goals:** one read of every channel's state for Claude to act on; a forward that reuses the in-channel path and its permission rule per target.

**Non-Goals:** listing Slack members; a Home Tab change; queueing a forward until a busy worker frees up; backfilling missing owners; a dedicated rebase tool (a rebase is a request forwarded like any other).

## Decisions

### Visibility is one shared filter

A single `visibleCodeChannels(ctx)` helper (in `src/codeChannels/`) returns the open entries whose repository the requester can read (`getVisibleRepos`) and, for `isPrivate` entries, that pass `checkConversationAccess`. Both tools use it, so a channel the list hides can never be forwarded to, and refusals never leak which hidden channel exists. An entry with `isPrivate` undefined (not yet backfilled) is treated as private.

*Alternative:* check privacy with `conversations.info` on each call. Rejected: the registry already records privacy, and the boot backfill fills the gaps.

### Freshness from GitHub, not local git

For each listed channel: `repos.compareCommits({ base: repo.branch || "main", head: entry.branch })` gives `behind_by` / `ahead_by`; when the channel has a PR URL, `pulls.get` gives `mergeable` (`false` means conflicts, `null` means not computed yet, reported as unknown). A 404 (branch never pushed) or any compare error makes the whole freshness `unknown`; `mergeable: null` or a failed `pulls.get` makes only `hasConflicts` `unknown`. The result type is `{ behindBy: number; aheadBy: number; hasConflicts?: boolean | "unknown" } | "unknown"`, with `hasConflicts` absent for a channel without a PR. Owner and repo come from `parseRepoUrl(repo.url)` (`src/github.ts`) and the pull number from `parsePrUrl` (`src/changes/pr.ts`), as `src/codeChannels/existingPr.ts` does. The channels' lookups run concurrently (`Promise.all`; open code channels are few), through `getOctokit({ repoUrl: repo.url })`.

*Alternative:* `git rev-list` in the query clone. Rejected: needs a fetch of every branch, and the query side is read-only and may lag the remote.

### Worker state is derived, not stored

`recording` if `isRecording`; else `waiting` if the active change has `waiting`; else `running` if `isWorkerBusy(entry)` or the channel is launching; else `idle`. `run.ts` exports a `codeChannelWorkerState(entry)` for this so the rules sit beside `isWorkerBusy`.

### The forward reuses `forwardToCodeChannelWorker` with live-run joining off

`forwardToCodeChannelWorker` gains an options argument `{ joinLiveRun?: boolean; startTs?: string }` (replacing the positional `startTs`, call sites updated). With `joinLiveRun: false`, a live handle or a `waiting` change returns `busy` before anything is sent. Everything else (Continue, fresh run, launch claim, recording check, plugin rules) stays one code path.

*Alternative:* call `isWorkerBusy` before forwarding. Rejected: racy against a run starting between the check and the forward; the decision belongs inside the function that already serializes launches.

### Per-target permission, sequential forwards

`forward_to_code_channel({ channelIds, request })` dedupes ids, then for each: find the entry among `visibleCodeChannels(ctx)` (missing → `refused`), require `resolveCodeChannelAccess` to be `dev` or `helper` (else `refused`), then forward. Forwards run one after another so launch claims and start messages stay ordered. The result is a list of `{ channelId, branch?, outcome }` with outcomes `started`, `refused`, `busy`, `recording`, `no_change`, `error`. Branch is included only for visible channels.

### Placement

Both tools join `clack:history` (with `find_changes`), registered in `src/tools/server.ts` only when `ctx.config.codeChannels?.enabled` and a Slack client exists. Neither is role-gated at registration: helpers are often members, and the per-target check is the gate. Each tool refuses at call time when the requester is not a Slack user (`isPluginRequester`, or no user id), so the refusal is visible to Claude rather than a missing tool. Tool-label mappings name the channel count or repo.

## Risks / Trade-offs

- [Many runs at once from one forward] → the worker pool queues past its capacity; busy channels are skipped rather than interrupted, and Claude sees each outcome.
- [Rebasing rewrites a branch someone else is working on] → the forward is credited to the requester in the channel's start message, and `list_code_channels` shows the owner so Claude can name who is affected before forwarding.
- [`checkConversationAccess` records a session grant for each visible private channel] → that matches what the requester can already see; no new reach.
- [GitHub rate use: up to two calls per channel per listing] → open code channels are few, so the burst stays small.
- [`slackAccessMode: "bot"` makes every private channel visible] → consistent with every other Slack read under that switch.

## Migration Plan

No data migration. Deploy as usual; no manifest change, no new scope. Rollback is reverting the commit.
