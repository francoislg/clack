# Tasks

## 1. Prototype walkthrough

- [x] 1.1 Write a scratchpad script (not in the repo) that plays a fake change in a throwaway code channel:
  - kickoff, milestones top-level with the diff refreshing;
  - a threaded progress answer;
  - a forwarded request;
  - the PR stage with its context bar and actions;
  - a failure with the recovery offer;
  - the merge summary and archive.

  The user clicks through it. Record the decisions that change the design in `design.md`, then archive the channel. Verify that the user has signed off on the flow.

## 2. Config and manifest

- [x] 2.1 Add `privacy: "origin" | "private"` (default `"origin"`) to `codeChannelsZod` (`src/configSchemas.ts`), `Config.codeChannels` (`src/config.ts`) and `CONFIG_SCHEMA.codeChannels` (`src/tools/admin/configSchema.ts`). Verify that config tests accept both values and that an invalid value fails boot naming `codeChannels.privacy`.
- [x] 2.2 Add `message.session` and `code_channel_action` to `requiredBotEvents` when `codeChannels` is on (`src/slack/requiredScopes.ts`, in the untyped event union). Verify `requiredScopes.test.ts` and `generate-manifest.test.ts` cover on and off, with no `*:write.invites` scope.
- [x] 2.3 Write `docs/code-channels.md` (the model, config, manifest re-upload, privacy, fallback, out of scope), add a CLAUDE.md summary paragraph linking it, and list `src/codeChannels/` in `docs/source-structure.md`. Verify that the links resolve.

## 3. Code-channel core (`src/codeChannels/`)

- [x] 3.1 Add the registry (design D1) on `createArrayStore` (`src/state/resilientStore.ts`) with a permissive zod entry schema, plus `findOpen(repo, branch)`, `findByChannel`, `record`, `markArchived` and the archived count. Verify unit tests for round trip, quarantine without wiping the other entries, and open versus archived lookup.
- [x] 3.2 Add the Slack adapter for `create`, `setProperties`, `setView` and `archive`, best-effort. Verify unit tests on `createSlackClientMock()` assert the arguments (origin, `is_private` only for `"private"`, `session_id`), that errors return a failure result without throwing, and that no `conversations.invite` call is ever made.
- [x] 3.3 Generalize `src/slack/agentSessionStatus.ts` (D6): optional `threadRoot` (none → no `thread_ts`), a release status of `active` or `suspended`, and `closeStatus` → `closed`. Existing per-thread callers stay unchanged. Verify with fake-timer unit tests in `agentSessionStatus.test.ts` for channel-level holds and keepalive, the release status, close, and that the per-thread tests still pass.
- [x] 3.4 Add the view and context-bar updates (D7): the cut diff with its note, the hash skip, the PR-stage bar with actions plus the `pull_request` view, and the reset on archive. Verify unit tests for each.
- [x] 3.5 Add `openCodeChannel(intent, origin)` (D2): create, kickoff (`t()`, EN+FR), a front session indexed at the kickoff message with the change's description, plan and origin link as `creationContext` and `codeChannel` set on it, the bar and plan, record; nothing posted in the origin thread. Return `null` on any failure. Verify unit tests for a new channel with nothing posted in the origin thread, a retried create, `origin_channel_externally_shared` → `null`, `feature_disabled` / `user_not_enabled` → `null`, no-origin naming, and an existing open channel.
- [x] 3.6 Add `archiveCodeChannel` (D11): summary, `closed`, bar reset, archive with `summary_message_ts`, worker release, `archivedAt`, the origin outcome (`t()`). Verify unit tests for each step and for idempotence on `already_archived`.

## 4. Worker in the channel

- [x] 4.1 Add the code-channel sink (D5): drop tool events into a step-label ring buffer, post milestones and the result top-level, refresh the diff on each milestone. Verify unit tests that no progress card is posted, that milestones and the success and failure results (with the recovery offer) carry no `thread_ts`, and that the diff refresh runs after each milestone (asserted on a mocked refresh).
- [x] 4.2 In the change-start path (`changeAction.ts` `triggerChangeWorkflow`, the auto-execute change path), open the channel when the feature is on and start the change directly on the front session through `runCodeChannelStart` (D5: the sink, the channel status hold, the top-level result). Make `report_status` post without `thread_ts` when `isCodeChannel(ctx.channelId)` is true (no change to `src/changes/execution.ts`). When the channel is already open, forward to it instead; on `null`, keep the thread. Verify `changeAction.test.ts` / `autoExecute.test.ts` cover a new channel, an open channel, fallback, feature off, and that tester runs never open a channel.
- [x] 4.3 Call `archiveCodeChannel` from `monitor.ts` (merged or closed), Clack's merge and close, and `discard`. Verify `monitor.test.ts` and `changeThreadActions.test.ts` assert the call and the outcome.
- [x] 4.4 Add `codeChannelId` to `PluginChangeOutcome` and fill it where the outcome is built. Verify `workflow.test.ts` asserts it with and without a channel.
- [x] 4.5 Update `docs/changes-workflow.md` with a code-channel section linking `docs/code-channels.md`. Verify that it names only existing modules.

## 5. Front turns

- [x] 5.1 Register the code-channel message route, only when the feature is on (D3): a registered channel runs a front turn (`processMessage` with `resumeSessionId`, trigger `mentions`) with its reply in a thread on the message, serialized per channel; bot messages, subtyped messages (`agent_view_added`) and the seed message (`agent_channel_origin_context` block) are ignored. Auto-respond, the investigation follow tee and the mention handler return early when the registry's synchronous `isCodeChannel(channelId)` is true; the mention handler also drops mentions in an unregistered `agent_channel` (cached `conversations.info`). A poster below the repo's `read` threshold gets a `t()` refusal and no turn. Verify handler unit tests on `createSlackAppMock()` for each branch, including that neither auto-respond nor the mention handler answers the seed, that an @mention in a code channel gets exactly one reply, and the refusal below repo read access.
- [x] 5.2 Add the front prompt's code-channel section (repo, branch, PR, worker state, triage rule). Verify a prompt-builder unit test that it's present only in code-channel turns.
- [x] 5.3 Add `forward_to_worker` (D4), dev+ and code-channel-only: `sendUpdate` when the run is live, an `update` follow-up when idle. Verify unit tests for each branch, that the idle run resumes the worker's earlier SDK session, that a worker detached by the idle release re-acquires its worktree, for the tool missing for members and outside code channels, and the served-schema integration test.
- [x] 5.4 Add `code_channel_progress` (D8). Verify unit tests for running, waiting, idle and failed, and the served-schema integration test.
- [x] 5.5 Add `confirm_pr_action` (D4), dev+ and code-channel-only. It stages a `merge` / `close` intent through the `IntentStore` (modeled on `src/tools/actions/requestUpdate.ts`), posts a `clack_merge_<n>` / `clack_close_<n>` confirm button (`t()`, EN+FR) in the reply thread, and returns a pending result. Its value comes from a new exported `encodeIntentRefValue(sessionId, ref)` in `src/slack/blocks.ts`, which `encodeActionValue`'s ref-based cases also call. In `triggerFollowUp` (`changeThreadActions.ts`), a session with `codeChannel` runs through `runCodeChannelFollowUp` (D5). Verify unit tests for staging and the posted button, the tool missing below dev, and a `changeThreadActions.test.ts` case where the button runs the merge on the channel's change. Run the served-schema integration test.
- [x] 5.6 Document `forward_to_worker`, `confirm_pr_action` and `code_channel_progress` in `docs/tools.md` (role, loading bucket: code-channel turns only). Verify that the inline-budget check still passes.

## 6. Context-bar actions

- [x] 6.1 Add the `code_channel_action` listener (D9): raw-payload logging, a permissive zod-parsed payload, a registry lookup, the dev+ check with an ephemeral refusal (`t()`), and fixed requests for `rebase` / `reviews` through the forward function. Verify handler unit tests for each key, an unknown key, an unregistered channel, a refused role and a malformed payload.

## 7. Idler summary

- [x] 7.1 Record `codeChannelId` on the idler activity entry (permissive field plus a `<#C…>` link in `detail`) in `src/plugins/idler/changeOutcomes.ts`. Verify `changeOutcomes.test.ts` with and without a channel.
- [x] 7.2 Render the link beside each change's PR in the summary prompt and update `docs/idler-plugin.md`. Verify the prompt test asserts the instruction.

## 8. Verification

- [x] 8.1 Add `src/codeChannels/codeChannels.integration.test.ts`, driving Accept → front question → forwarded request → PR → Rebase click → merge on the canonical fakes, with nothing stubbed in `src/codeChannels/`. Verify that it asserts each step's Slack calls.
- [x] 8.2 Run `npm run check` and verify that everything passes, including the i18n parity and guard tests.
- [x] 8.3 Run `openspec validate code-channels --strict` and verify it passes.
- [ ] 8.4 After deploy, with the user's go: run the full flow on a test repo. Record in `docs/code-channels.md` which sidebar label each status shows and the logged `code_channel_action` payload shape, and tighten the D9 schema to that shape. Verify every spec scenario visible in Slack.

## 9. Slack built-ins

- [x] 9.1 Stop button (D14): channel-level `agent_session_stopped` in a code channel stops the worker. Verify a handler unit test, and that a thread-level stop is unchanged.
- [x] 9.2 Summary message and agent resource (D15). Verify unit tests that the result post sets the summary message and that `setPrStage` sets the resource.
- [x] 9.3 Plan canvas (D16): `canvases:write` in `requiredBotScopes` with code channels on, canvas creation and attachment at open with the `block_kit` fallback, `update_plan` worker tool for code-channel runs, unresolved comments appended to each run's instructions and shown by `code_channel_progress`. Verify unit tests for each, the manifest test, and the served-schema test.
- [x] 9.4 Plan-steps view (D17): step parsing, the view, the `block_actions` listener (dev+, note, forward), and the rebuild on `update_plan`. Verify unit tests for each, including a member's refusal.
- [x] 9.5 Slash commands (D18): `setCommands` at open, the `app.command` listener with raw logging, `progress` / `rebase` / `reviews` / `merge` / `close`, and the dev+ check. Verify handler unit tests for each command, a member's refusal and a non-code channel.
- [x] 9.6 Update `docs/code-channels.md` with the built-ins.

## Workflow follow-up

- Archive the change with `/opsx:archive` in the same commit as the implementation.
