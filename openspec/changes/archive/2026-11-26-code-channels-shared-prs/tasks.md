# Tasks

## 1. Registry: requester and privacy

- [x] 1.1 Add optional `requesterId` and `isPrivate` to `codeChannelEntryZod` (`src/codeChannels/registry.ts`), keeping the reader permissive. Have `openCodeChannel` (`src/codeChannels/open.ts`) record both. Extend `registry.test.ts` and `open.test.ts`: both fields are recorded, and an entry without them still parses.
- [x] 1.2 Inside `reregisterOpenCodeChannelCommands` (`src/codeChannels/commands.ts`, called from both `src/index.ts` at cold boot and `src/lifecycle.ts` on soft restart), backfill a missing `isPrivate` from `conversations.info` for each open channel. Log a failure per channel and leave the field missing. Test it in `commands.test.ts`.

## 2. Plugin requests in an open channel

- [x] 2.1 Move `isPluginSystemActor` from `src/changes/workflow.ts` to `src/changeOutcomeListeners.ts` as exported `isPluginRequester(id)`, and update `workflow.ts` to import it. Add `requesterLabel(id)` beside it (a plugin's name, or `<@id>`). Unit-test both.
- [x] 2.2 Add `busy` to `PluginChangeOutcome.status` (`src/changeOutcomeListeners.ts`) and to the SDK's `PluginChangeOutcome` doc and type (`src/plugins-sdk/sdk.ts`). Update every exhaustive `Record` over the status so it typechecks.
- [x] 2.3 Replace `<@{user}>` with `{who}` in `codeChannels.kickoff`, `kickoff_no_link`, `forwarded_request`, `run_started_command`, `record_started` and `done_started` (`en.ts`/`fr.ts`), and pass `requesterLabel(...)` at each call site in `src/codeChannels/` (including the kickoff in `open.ts`). Update the affected tests: a user still renders as `<@U…>`, and `plugin:idler` renders as `idler` with no `<@`.
- [x] 2.4 In `forwardToCodeChannelWorker` (`src/codeChannels/run.ts`), return `busy` for a plugin requester when a live handle exists, never calling `sendUpdate`. Have the update run's background task call `notifyChangeOutcome(requesterId, …)` with `succeeded` (and the PR URL) or `failed` from `runCodeChannelFollowUp`'s result, including the channel id. Test both in `run.test.ts`, mocking `notifyChangeOutcome`.
- [x] 2.5 In `forwardToOpenChannel` (`src/codeChannels/start.ts`), for a plugin requester, map the forward outcome to a notification:
  - `busy` and `recording` → `busy`;
  - `no_change` → `refused`;
  - `started_update` → `started` with `codeChannelId`.

  A plugin request that starts no run posts nothing in the channel; a started update run posts only its own start message. Test the mapping and the silence in `start.test.ts`.

## 3. PR at open for an existing branch

- [x] 3.1 Add a helper in `src/codeChannels/` (for example `existingPr.ts`) that returns the branch's open PR URL and title through `pulls.list({ head, state: "open" })`, or undefined, logging errors. Unit-test it with a mocked Octokit.
- [x] 3.2 Add an optional `existingPrUrl` to `ChangePlan` (`src/changes/types.ts`), and seed the active change's `prUrl` from it where `runAcquiredChangeWorkflow` (`src/changes/workflow.ts`) builds the `ActiveChangeState`. Test the seeding in `workflow.test.ts`.
- [x] 3.3 In `startInCodeChannel`, when `intent.resumeRemoteBranch` is set, call the helper after the channel opens. On a hit, call `setPrStage` and set `plan.existingPrUrl`. Test the hit, the miss and the failure in `start.test.ts`.

## 4. ensure_pr keeps a person's PR text

- [x] 4.1 Extract the viewer-login comparison in `src/tools/worker/readPrFeedback.ts` (`viewer { login }` and `isFromClack`) into an exported helper both tools use, and unit-test it.
- [x] 4.2 In `src/tools/worker/ensurePR.ts`, fetch the viewer login with that helper and call `pulls.update` on an existing PR only when its author is Clack's identity. Otherwise, or when the viewer login can't be fetched, return `description_kept: true` with a note. Cover a Clack-authored PR, a human-authored PR and a failed viewer lookup in `ensurePR.test.ts`.

## 5. Idler

- [x] 5.1 Add SDK member `findOpenCodeChannel(repo, branch)` to `ClackSdk` (`src/plugins-sdk/sdk.ts`) and wire it in `internal/factory.ts`, returning null with code channels off. Update `createFakeSdk` and the façade parity if needed, and test the factory wiring.
- [x] 5.2 Add a `find_code_channel` tool to the idler's cron-only `idler:ledger` group, backed by `sdk.findOpenCodeChannel`, with a tool mapping label. Test it with the canonical fake SDK.
- [x] 5.3 Add `change_busy` to the idler activity kind enum (`activity.ts`) and `OUTCOME_KINDS` (`changeOutcomes.ts`). Keep it out of `CHANGE_OUTCOME_KINDS` and the summary's outcome groups. Test it in `changeOutcomes.test.ts`.
- [x] 5.4 Update the work prompt (`src/plugins/idler/prompts/work.ts`):
  - `change_busy` means retry on a later fire, never groom;
  - a dev-opened code channel's PR is worked like its own;
  - when a fire acts on a unit without staging a change, call `find_code_channel` for its branch and post one mention-free line with `deliver_to` that channel.

  Update `work.test.ts`.

## 6. Home Tab

- [x] 6.1 Add `src/slack/codeChannelsHomeTab.ts`, building the "Open code channels" section:
  - one block, newest first, at most 15 lines and 2,900 characters, with "and N more" past the cap;
  - private channels listed only to their requester;
  - i18n keys in `en.ts`/`fr.ts`.

  Test it in `codeChannelsHomeTab.test.ts`, mocking `listOpenCodeChannels`.

- [x] 6.2 Render the section in `buildHomeView` (`src/slack/homeTab.ts`) after Workers, for devs and above, when code channels are enabled. Extend `homeTab.test.ts`.

## 7. Docs and verification

- [x] 7.1 Update `docs/code-channels.md`, `docs/idler-plugin.md` and `docs/changes-workflow.md` (`ensure_pr` ownership).
- [x] 7.2 Run `npm run check`.
- [x] 7.3 Run `openspec validate code-channels-shared-prs --strict`.
