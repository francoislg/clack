# Proposal

## Why

Once a code channel closes, Clack can no longer find it. `list_code_channels` shows only open channels, and `find_changes` only active changes. So a question like "what did Clack merge on Tuesday, and from which channel?" goes unanswered, even though the registry keeps every archived entry with its `archivedAt`.

## What Changes

- Add a `find_closed_code_channels` query tool in the `clack:history` group. It is gated like `list_code_channels`: only while code channels are on, and only for a Slack-user requester.
  - It lists the archived code channels the requester can see that closed on a given local day (`on`) or within a range (`from`/`to`).
  - Optional filters: `repo` and `branch`.
  - Results come newest first and are capped.
- Each result carries:
  - repository, branch and channel id;
  - owner, plus the front session id, which can be passed to `find_session_transcript`;
  - when the channel was opened and closed;
  - how it ended (`merged`, `closed`, `discarded`, `done`, or `unknown`);
  - its PR, with state, merge time and close time read from GitHub.
- Archiving a code channel records how it ended (`archivedOutcome`) alongside `archivedAt`. Channels archived before this change read as `unknown`.
- PR lookup:
  - With a recorded PR URL, the tool reads that PR.
  - Without one, it looks for the PR whose head is the channel's branch, in any state.
  - A failed lookup leaves that channel's PR fields unknown and never fails the search.
- Visibility follows the open-channel rule: the requester's role must meet the repository's read threshold, and a private channel is shown only to its members. A channel whose membership cannot be confirmed is left out.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `code-channel-overview`:
  - The tool gate now covers `find_closed_code_channels` as well.
  - New requirements cover which closed channels a requester can see, what the tool reports, and how the PR is resolved.
- `code-channels`: archiving records how the channel ended.

## Impact

- **Registry:** `src/codeChannels/registry.ts`. The zod schema gains the optional field `archivedOutcome`, and `claimCodeChannelArchive` takes the outcome. `src/codeChannels/archive.ts` passes it in.
- **Visibility:** `src/codeChannels/visible.ts`. The access filter is shared between open and archived entries.
- **New tool:** `src/tools/query/findClosedCodeChannels.ts`, with tests.
  - It is registered in `src/tools/server.ts`, `src/tools/coreToolGroups.ts` and `src/tools/toolNameValidator.ts`.
  - Its tool label goes in `data/default_configuration/tool_mapping/clack.json`.
- **GitHub:** `src/github.ts`'s branch PR lookup (`listOpenPrsForBranch`, renamed `listBranchPrs`) takes the PR state, so it can list a branch's PRs in any state. `src/changes/pr.ts` shares its merged/closed/open mapping (`prStateOf`).
- **PR resolution:** new `src/codeChannels/closedPr.ts` (`readClosedChannelPr`), with tests.
- **Docs:** `docs/code-channels.md`, `docs/tools.md` and `data/default_configuration/user/topics/clack+history/history.md`.
- **No migration:** `archivedOutcome` is optional, so existing state parses unchanged.
- **No new Slack scopes.**
