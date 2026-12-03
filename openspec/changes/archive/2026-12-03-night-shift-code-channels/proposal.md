# Proposal

## Why

Night Shift (the idler plugin's work fires) only tends PRs Clack authored that its discovery pass finds, and it rebases only PRs open two weeks or more. A code channel without a PR, or one the PR search misses, is never followed overnight, so branches drift behind main and review comments wait until someone asks. Every open code channel should be followed by default, with a way for the people working in it to opt out.

## What Changes

- A new `sdk.codeChannels` surface. It is shaped like `sdk.users`:
  - `list()` returns the open code channels, each with its worker state and, on request, its branch freshness.
  - `get(channelId)` returns one channel.
  - `access(userId, channelId)` says whether that user is a dev or a helper of the channel, or neither.
  - `data(schema)` reads and merges the calling plugin's own data on a channel.
- Plugin data is stored on the channel's registry record, under the plugin's name. It lives and archives with the channel. No plugin can read another plugin's data.
- A new idler tool, `night_shift`, in a new on-demand group, `idler:code-channels`. Turning Night Shift off or on is prompt-based: people ask Clack, and Clack calls the tool. Only the channel's devs and helpers can change the setting.
- By default Night Shift follows every public code channel on an allowlisted repo. A private channel is followed only after a dev or helper of that channel turns Night Shift on for it.
- The idler's discovery fire lists the followed code channels:
  - It creates or refreshes one ledger unit per channel.
  - It reuses an existing unit when one already tracks the channel's branch or PR.
- The idler's work fire:
  - It advances a code-channel unit by asking the channel's worker for one step: a rebase when the branch is behind or its PR has conflicts, or "read reviews" when the PR has new review comments.
  - Each request is staged as a change on the branch, so the channel's worker handles it.
  - A busy worker is retried on a later fire.
  - It never merges.
- `idler/tools/codeChannel.ts` (`find_code_channel`) keeps working unchanged.

## Capabilities

### New Capabilities

- `plugin-code-channels`: the plugin-facing code-channel surface: listing channels, reading one, checking a user's access, and per-plugin channel data.

### Modified Capabilities

- `idler-plugin`:
  - Night Shift follows every open code channel on an allowlisted repo, with an opt-out per channel, and asks the channel's worker for rebases and review handling.
  - The "works shared code channels as its own" requirement changes. Discovery now creates code-channel units itself, instead of only acting on PRs it already tracks.

## Impact

- Code:
  - `src/plugins-sdk/sdk.ts`: the `ClackSdkCodeChannels` types and the `codeChannels` member.
  - `src/plugins-sdk/internal/` (a new `codeChannels.ts`, wired in `factory.ts`).
  - `src/codeChannels/registry.ts`: a `pluginData` field and a serialized merge.
  - `src/codeChannels/view.ts` (new): one mapper from a registry record to the channel view, shared by `list_code_channels` (`src/tools/query/listCodeChannels.ts`) and the plugin surface.
  - `src/plugins/idler/`: the new tool and group, the discovery and work prompts, and the ledger tool that lists channels.
- State: `data/state/code-channels.json` entries gain an optional `pluginData` object. The reader stays permissive, so older files still load.
- No Slack manifest change, no new scope, no new slash command.
- Docs:
  - `docs/idler-plugin.md`
  - `docs/code-channels.md`
  - the plugin-author section of `src/plugins/CLAUDE.md`, which lists the SDK surfaces.
