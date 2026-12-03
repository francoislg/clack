# Proposal

## Why

With several code channels open, there is no way to ask Clack "which channels are behind main, and who owns them?" or to act on several of them at once. The Home Tab lists open channels without their state, `find_changes` misses channels whose change is no longer active and gives no channel id, and `forward_to_worker` only works from inside its own channel. A request like "verify every code channel is up to date and rebase the ones that need it" means visiting each channel by hand.

## What Changes

- New query tool `list_code_channels`: every open code channel the requester can see, with its repository, branch, channel, PR, worker state (idle, busy, waiting for capacity, recording), owner (the user who requested the change, or unknown), helpers, how many commits the branch is behind and ahead of the repository's default branch, and whether its PR has conflicts.
- New action tool `forward_to_code_channel`: forwards one request to one or more code channels' workers from any turn, through the same path as `forward_to_worker`. Each target is checked on its own: the requester must be a dev of that channel (dev+ with write access to its repository) or one of that channel's helpers, and must be a member of it when it is private. Refused, busy and recording channels are skipped and named in the result; the tool never joins a live run.
- Visibility: both tools only show or reach channels on repositories the requester can read, and a private channel only to its members.
- Ownership: the forward is attributed to the requester in the target channel's start message; the channel's owner is not DMed.
- Both tools live in the `clack:history` core group and exist only while `codeChannels.enabled` is on.

## Capabilities

### New Capabilities

- `code-channel-overview`: listing the open code channels with their state, owner and freshness, and forwarding a request to several channels' workers from outside them, under per-channel permission checks.

### Modified Capabilities

- `code-channel-helpers`: a helper can forward work to their channel's worker from outside that channel too, through `forward_to_code_channel`; every other channel still refuses them.

## Impact

- New: `src/tools/query/listCodeChannels.ts`, `src/tools/actions/forwardToCodeChannel.ts`, `src/codeChannels/visible.ts`, `src/codeChannels/freshness.ts` (each with tests).
- Touched: `src/tools/server.ts` (registration), `src/tools/coreToolGroups.ts` (`clack:history`), `src/tools/toolNameValidator.ts`, `src/codeChannels/run.ts` (worker state, and a forward mode that skips live runs) and its callers (`forwardToWorker.ts`, `contextActions.ts`, `stepsListener.ts`, `start.ts`), `data/default_configuration/tool_mapping/clack.json`, `data/default_configuration/user/topics/clack:history/history.md`, `docs/code-channels.md`, `docs/tools.md`.
- GitHub API: one compare call per listed channel, plus one pull-request read per channel with a PR. No new Slack scope.
