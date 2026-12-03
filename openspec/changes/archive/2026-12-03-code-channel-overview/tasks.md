# Tasks

## 1. Shared code-channel reads

- [x] 1.1 Add `codeChannelWorkerState(entry)` to `src/codeChannels/run.ts` (`recording` → `waiting` → `running` (busy or launching) → `idle`), with unit tests in `run.test.ts` covering each state; verify with `npm run test:related -- src/codeChannels/run.ts`
- [x] 1.2 Add `visibleCodeChannels(ctx)` in a new `src/codeChannels/visible.ts`: open entries on repos the requester can read, private (or privacy-unknown) ones only when `checkConversationAccess` allows; new `visible.test.ts` mocks the registry, repo access and requester access and covers readable/unreadable repo, private member/non-member, unknown privacy, archived; verify the test passes
- [x] 1.3 Add `readBranchFreshness(repo, branch, prUrl?)` in a new `src/codeChannels/freshness.ts` over `getOctokit` (`compareCommits` against `repo.branch || "main"`, `pulls.get` `mergeable`; owner/repo via `parseRepoUrl`, pull number via `parsePrUrl`), returning `{ behindBy: number; aheadBy: number; hasConflicts?: boolean | "unknown" } | "unknown"` (whole value `"unknown"` on a 404 or compare error; only `hasConflicts` `"unknown"` when `mergeable` is null or `pulls.get` fails; `hasConflicts` absent without a PR); new `freshness.test.ts` mocks Octokit (via `stub<T>()`) for behind/ahead, conflicts, `mergeable: null`, 404 and thrown errors; verify the test passes

## 2. list_code_channels

- [x] 2.1 Create `src/tools/query/listCodeChannels.ts` (optional `repo` filter; repo, branch, channelId, prUrl, state, owner or `unknown`, helpers with grantedBy, freshness; freshness lookups run concurrently with `Promise.all`) and `listCodeChannels.test.ts` with deps mocked (visibility, state, freshness); covers the filter, unknown owner, a failing freshness lookup that keeps the channel, and no Slack-user requester refused; verify the test passes
- [x] 2.2 Register it in `src/tools/server.ts` when `codeChannels.enabled` and a Slack client exist (no role gate; the non-Slack-user refusal is the tool's own, task 2.1), add it to `clack:history` in `src/tools/coreToolGroups.ts` (group description included) and to `src/tools/toolNameValidator.ts`; verify `src/tools/servedToolSchemas.integration.test.ts` and the server/group tests pass, and that the tool is absent with code channels off
- [x] 2.3 Add a label for `list_code_channels` to `data/default_configuration/tool_mapping/clack.json` (repo when given); verify the tool-mapping tests pass

## 3. forward_to_code_channel

- [x] 3.1 Change `forwardToCodeChannelWorker` to take `{ joinLiveRun?, startTs? }` options and return `busy` without sending when `joinLiveRun` is false and the change has a live handle or is waiting; update every call site (`forwardToWorker.ts`, `contextActions.ts`, `stepsListener.ts`, `start.ts`) and their tests; add `run.test.ts` cases for the no-join path, including that a run it starts is an update/Continue/fresh run with no PR outcome (so it has no merge or close tools); verify with `npm run test:related -- src/codeChannels/run.ts`
- [x] 3.2 Create `src/tools/actions/forwardToCodeChannel.ts` (`channelIds` deduped, `request`; per target: visible → `resolveCodeChannelAccess` dev/helper → forward with `joinLiveRun: false`; sequential; outcomes `started` / `refused` / `busy` / `recording` / `no_change` / `error`; branch only for visible channels; English results) and `forwardToCodeChannel.test.ts` mocking visibility, access and the forward port: helper allowed on own channel and refused elsewhere, dev below write refused, private non-member refused, unknown and archived ids refused without detail, duplicate ids forwarded once, busy / recording / no_change reported, one target throwing while others forward, a non-Slack-user requester refused, and a forward into a channel owned by someone else sends that owner nothing (the forward port gets the requester's id); verify the test passes
- [x] 3.3 Register it in `src/tools/server.ts` (codeChannels enabled, Slack client, ports available; no role gate), add it to `clack:history` and `toolNameValidator.ts`, and add a tool label naming the channel count; verify the served-schema integration test and server tests pass

## 4. Instructions and docs

- [x] 4.1 Update `data/default_configuration/user/topics/clack:history/history.md`: when to use `list_code_channels`, that `forward_to_code_channel` skips busy channels and must name the owner before rewriting someone else's branch (e.g. a rebase); verify the inline/instruction budget tests pass
- [x] 4.2 Document both tools in `docs/code-channels.md` (overview, freshness, cross-channel forwarding and its permission rule) and `docs/tools.md` (the `clack:history` roster); verify the docs name only files that exist

## 5. Verification

- [x] 5.1 Run `npm run check` (all type-checks, lint, format, full suite including guard tests) and verify it passes
- [x] 5.2 Run `openspec validate code-channel-overview --strict` and verify it passes
