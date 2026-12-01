# Tasks

## 1. Helpers on the registry

- [x] 1.1 Add optional `helpers: { userId, grantedBy, grantedAt }[]` to `codeChannelEntryZod` (permissive: no `.strict()`, no date coercion), and add `addCodeChannelHelper(channelId, helper)` and `removeCodeChannelHelper(channelId, userId)` through the registry's write chain. Adding is idempotent, and both functions return whether anything changed. Verify with `registry.test.ts` cases: an entry without `helpers` still parses, add then remove round-trips, adding a duplicate reports no change, and an archived channel is never written.

## 2. Access resolver

- [x] 2.1 Create `src/codeChannels/access.ts` with `resolveCodeChannelAccess({ userId, role }, entry, deps)` returning `"dev" | "helper" | "none"`, following the design's pseudocode. Inject `getRole` (for the granter), `getConfig`, `findRepoByName`, `canReadRepo` and `canWriteRepo` as deps. Verify with `access.test.ts` (mocked deps), covering: dev; dev below the write threshold; `system` role; helper; helper whose granter's role dropped below dev; helper whose granter's role is unchanged but no longer meets the write threshold; helper below read; a helper of channel A resolved against channel B's entry (`none`); helper promoted to dev; archived entry; unknown repo.

## 3. Gates use the resolver

- [x] 3.1 Add `codeChannelAccess?: CodeChannelAccess` to `QueryToolContext` (`src/tools/types.ts`) and to `BuildQueryContextParams`. In the query setup of `src/claude/index.ts`, when `session.codeChannel` is set and `config.codeChannels?.enabled` is true, load the entry with `findCodeChannelByChannel(session.codeChannel.channelId)` and resolve with the turn's `userId` and `role`, then pass the result to `buildQueryContext`. A missing entry resolves to `"none"`. In `src/tools/server.ts`, gate `confirm_pr_action`, `forward_to_worker` and `request_recording` on `ctx.codeChannelAccess` being `"dev"` or `"helper"` in place of `canRequestChanges(ctx.role)`, and leave `ctx.role` untouched. Verify with server toolset tests: a member with `codeChannelAccess: "helper"` gets the three tools and none of the dev-tier tools (`propose_change`, `cancel_worker_run`, admin tools), a member with `"none"` gets none of them, and a dev with `"dev"` gets them. Also verify with a test of the query-setup wiring (resolver mocked) that the resolved level reaches the tool context.
- [x] 3.2 `codeChannelSection` in `src/claude/promptBuilder.ts`: say "When the requester asks for work on this change" in place of "When a developer asks". Verify with `promptBuilder.test.ts`.
- [x] 3.3 `record.ts`: replace the role check with the resolver (`refused_role` when the level is `none`). Verify in `record.test.ts` for a helper, a member, and a dev below the write threshold.
- [x] 3.4 `stepsListener.ts`: replace the role check with the resolver. Verify in `stepsListener.test.ts` that a helper's step click forwards and a member's click gets `codeChannels.dev_only`.
- [x] 3.5 `commands.ts`: replace the role check with the resolver. `/rebase`, `/reviews`, `/record`, `/merge` and `/close-pr` accept `dev` or `helper`, and `/done` requires `dev`. Verify in `commands.test.ts`: a helper runs `/rebase` and `/merge` (the confirm is posted), a helper's `/done` is refused, and a member is refused.

- [x] 3.6 Register `merge_pr` and `close_pr` only on the worker run of a confirmed merge or close follow-up: add `prOutcome?: "merge" | "close"` to `WorkerToolContext` / `BuildWorkerContextParams`, gate the two tools in `buildWorkerTools` on it, and pass it from `handleFollowUp` for `merge` / `close`. Verify with `server.test.ts` (no outcome: neither tool; merge: `merge_pr` only; close: `close_pr` only), `workflow.test.ts` (merge and close pass their outcome, update passes none) and the served-schemas check covering both tools.

## 4. The `/helpers` command

- [x] 4.1 Create `src/codeChannels/helpersCommand.ts` with its own `helpersCommand.test.ts`. It parses `add <user>`, `remove <user>` and no argument, accepting `<@U…|name>`, `<@U…>` and a bare `U…` id. Any other argument gets the usage note. With no argument, anyone gets a private list of the helpers and who added each. `add` and `remove` require the `dev` level and validate the target: for `add`, below dev, meets the read threshold and not already a helper; for `remove`, currently a helper. Each successful change posts a visible channel line naming both users. Verify that `helpersCommand.test.ts` covers every adding, removing and listing scenario in `specs/code-channel-helpers/spec.md`, with the registry functions and the resolver mocked and asserted with `toHaveBeenCalledWith`.
- [x] 4.2 Register `helpers` in `CODE_CHANNEL_COMMANDS` and `COMMAND_PATTERN` with `should_escape: true` and an `argument_hint`, and route it from `commands.ts` to `helpersCommand.ts`. Add EN and FR strings for its description, usage, list, empty list, refusals (not dev, already a helper, is a dev, no read access, not a helper) and the visible add and remove lines. Verify with `commands.test.ts` (the registered set includes `helpers` with `should_escape`, and `/helpers` is routed) and the i18n parity test.

## 5. Docs and integration

- [x] 5.1 Document helpers in `docs/code-channels.md`: who can add them, what they unlock, when they stop counting, and the `/helpers` syntax. Verify that the doc's command list matches `CODE_CHANNEL_COMMANDS`.
- [x] 5.2 Add a case to `src/codeChannels/codeChannels.integration.test.ts`: a dev adds a member as helper, the helper's `/rebase` is forwarded, and the helper's `/done` is refused. After the granter is demoted, the helper's `/rebase` is refused, and the same holds after the repo's write threshold is raised above the granter's role. Verify that the test passes.
- [x] 5.3 Run `npm run check` and `openspec validate channel-dev-grants --strict`, and verify both pass.

## Workflow follow-up

- Live-test on the VM: `/helpers add @user` in a real code channel, to confirm that `should_escape` delivers `<@U…>`, then a forward from the helper.
- Archive the change with its implementation in the same commit.
