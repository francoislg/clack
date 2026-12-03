# Tasks

## 1. Registry: per-plugin channel data

- [x] 1.1 Add `pluginData: z.record(z.string(), z.unknown()).optional()` to `codeChannelEntryZod` in `src/codeChannels/registry.ts`. Add `mergeCodeChannelPluginData(channelId, plugin, partial)`. It runs through `patchOpenEntry`, merges shallowly into `pluginData[plugin]`, and returns false on an archived or unknown channel. Verify with tests in `registry.test.ts`:
  - merge then read;
  - an archived channel returns false and is left unchanged;
  - two plugins' data stay separate;
  - a merge and an `addCodeChannelHelper` issued together keep both;
  - a record without `pluginData` still loads.

## 2. SDK: `sdk.codeChannels`

- [x] 2.0 Create `src/codeChannels/view.ts` with the `CodeChannelView` type, `codeChannelView(entry, state, freshness?)` and `readEntryFreshness(entry, config, readBranchFreshness)` (design decision 2).
  - Switch `src/tools/query/listCodeChannels.ts` to the mapper. Its entries gain `isPrivate`.
  - Verify with `view.test.ts`: owner falls back to `unknown`, helpers map `grantedBy` to `addedBy`, an unknown privacy reads as private, and an unconfigured repository gives freshness `"unknown"` without a lookup.
  - Update `listCodeChannels.test.ts` for `isPrivate`; it must still pass.
- [x] 2.1 Add the `ClackCodeChannel`, `ClackSdkCodeChannelData<T>` and `ClackSdkCodeChannels` types to `src/plugins-sdk/sdk.ts`, plus the `codeChannels` member on `ClackSdk`.
  - The member has `list(opts?: { freshness?: boolean })`, `get(channelId)`, `access(userId, channelId)` and `data(schema)`.
  - Each type gets a doc comment.
  - Verify with `npm run typecheck`.
- [x] 2.2 Create `src/plugins-sdk/internal/codeChannels.ts` with `createCodeChannelsSurface(deps, pluginName, warn)`, following design decisions 2 and 3.
  - Deps are injected, with real defaults.
  - Views are built with `codeChannelView` (task 2.0).
  - Worker state comes through the code-channel ports, reading `idle` when no ports are set.
  - Data that fails the schema reads as null and logs a warning.

  Verify with `codeChannels.test.ts`, with every dep mocked:
  - `list()` and `get()` return the full view of open channels, built from `codeChannelView`;
  - worker state reads `idle` when no ports are set;
  - disabled code channels give an empty list, none, `"none"` and false;
  - an unknown or archived channel answers access `"none"` and a merge false;
  - an archived channel reads as none;
  - freshness is read only when asked for;
  - access maps to dev, helper and none;
  - data is scoped to the calling plugin;
  - a failed schema reads as null and warns.
- [x] 2.3 Wire the surface in `src/plugins-sdk/internal/factory.ts` as `codeChannels`. Add it to the fake SDKs (`createTestClackSdk` and trivia's `createFakeSdk`) as needed so they still satisfy `ClackSdk`. Verify with `npm run typecheck`, `npm run typecheck:external-plugin`, and `src/plugins-sdk/sdkHelpers.guard.test.ts`.
- [x] 2.4 Document `sdk.codeChannels` in the SDK section of `src/plugins/CLAUDE.md` and in `docs/external-plugins.md`, if that file lists SDK members. Verify by reading the result.

## 3. Idler: followed channels and the opt-out tool

- [x] 3.1 Add `codeChannels: z.boolean().default(true)` to the idler's `sourcesSchema` (`src/plugins/idler/config.ts`), to its defaults, and to the `IdlerSources` type. Add a `codeChannelsSource` argument to `set_idler_config` in `tools/management.ts`. Verify with config tests: a missing value reads as `true`, and `false` round-trips. Add a `set_idler_config` test.
- [x] 3.2 Create `src/plugins/idler/codeChannels.ts`. It holds the idler's channel-data zod schema (`{ nightShift?: { enabled, by, at } }`) and a pure `isFollowed(channel, data, config)` that implements design decision 5. Verify with `codeChannels.test.ts`, covering:
  - a public channel with no setting;
  - a channel turned off;
  - a private channel with no setting, and one turned on;
  - a repository outside the allowlist;
  - the source turned off.
- [x] 3.3 Add the `night_shift({ channelId, enabled? })` tool in `src/plugins/idler/tools/nightShift.ts`.
  - Register it in a new on-demand group, `code-channels`, in `index.ts`. The group's minRole is `member`. Its description names the verbs: turn Night Shift on or off for a code channel, and check it.
  - Give it a tool label.
  - Changing the setting:
    - It refuses a null or `plugin:` requester.
    - It requires `sdk.codeChannels.access` to return dev or helper.
    - It merges `{ nightShift: { enabled, by: requesterId, at } }`.
  - Reporting: a public channel reports to anyone; a private one only to its devs and helpers.
  - Results are English (via-Claude path).

  Verify with `tools.test.ts` cases using the canonical fake SDK:
  - a dev turns it off;
  - a helper turns it on;
  - a member without access is refused and nothing is merged;
  - a plugin requester is refused;
  - a status report on a public channel, and a refused report on a private one.
- [x] 3.4 Add the cron-only ledger tool `list_followed_code_channels` in `tools/codeChannel.ts` and register it on the `ledger` group. It calls `sdk.codeChannels.list({ freshness: true })`, reads each channel's idler data, keeps the channels `isFollowed` accepts, and returns repo, branch, channelId, prUrl, state, freshness and owner. Verify with a unit test (channels followed and channels filtered out) and with `servedTools.integration.test.ts`, which still passes.

## 4. Idler prompts

- [x] 4.1 In the discovery prompt (`prompts/sync.ts`), when `sources.codeChannels` is on, add a step:
  - call `list_followed_code_channels`;
  - for each channel, reuse the open unit that references its branch or PR, adding the channel as a reference; otherwise create `code-channel:<repo>:<branch>`;
  - close the units of channels no longer listed.

  Verify with `sync.test.ts` assertions that the step is present when the source is on and absent when it is off.
- [x] 4.2 In the work prompt (`prompts/work.ts`), add the code-channel step from design decision 7:
  - re-read freshness through `list_followed_code_channels`;
  - stage a rebase when the branch is behind or has conflicts; otherwise review handling when the PR has reviews newer than the cursor; otherwise nothing. Unknown freshness never causes a rebase.
  - Rewrite the existing "A PR whose code channel a developer opened…" line so that every fire, before staging on any branch with an open code channel, checks that the channel is followed, and stages nothing when it isn't.

  `buildWorkPrompt` serves both the `work` and `work-late` fires, so both get the change. Verify with `work.test.ts` assertions on the new text, updating the existing assertion for the rewritten line.
- [x] 4.3 Update `docs/idler-plugin.md` (the code-channel source, the opt-out tool, the default for private channels) and `docs/code-channels.md` (plugin data on channel records, Night Shift). Verify by reading the result.

## 5. Verification

- [x] 5.1 Run `npm run check`; it must be fully green. This includes the plugin boundary guard and the inline-budget check, which confirm the new group adds no inline schema bytes.
- [x] 5.2 Run `openspec validate night-shift-code-channels --strict`; it must pass.

## Workflow follow-up

- Archive with `/opsx:archive`, then commit the archived spec with the code.
- Flag the coordinator before editing `src/plugins/idler/**` (night-shift-audit has an open item there).
