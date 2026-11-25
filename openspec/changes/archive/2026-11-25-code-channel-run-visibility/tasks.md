# Tasks

## 1. Delivery and config

- [x] 1.1 Add `recordingDelivery: z.enum(["channel", "thread"])` (optional, `"channel"` when unset) to `codeChannelsZod` in `src/configSchemas.ts`. Verify with config schema tests: unset reads as `"channel"`, and an invalid value fails with a message naming the key.
- [x] 1.2 Add `ChangeRequest.topLevelDelivery?: boolean` (`src/changes/types.ts`) and carry it into the worker context as `topLevel` in `src/changes/execution.ts`. When it is unset, it defaults to `isCodeChannel(channel) && kind !== "test"`. Verify with execution tests for the explicit, default-code-channel and thread cases.
- [x] 1.3 Make `report_status` omit `thread_ts` from its post, and `record_and_upload` omit it from its upload and its `markUploaded` ledger entry, exactly when `ctx.topLevel` is set (`src/tools/worker/`). That replaces `report_status`'s `isCodeChannel` check. `ctx.topLevel` is set by every worker-context builder: the two in `src/changes/execution.ts` and the follow-up one in `src/changes/workflow.ts`. Verify with each tool's unit test for top-level and threaded runs.

## 2. Run start message and task card

- [x] 2.1 Add a transport override option to `createConfiguredStreamer` (`src/streaming/createStreamer.ts`). Verify with `createStreamer.test.ts`.
- [x] 2.2 Change `runInChannel` (`src/codeChannels/run.ts`):
  - take `requesterId` and `startText`;
  - post the top-level start message;
  - create the streamer on its thread (`userId: requesterId`, transport `streamThenUpdate`);
  - send each event to the sink and the streamer;
  - close the card without a final answer when the run ends.

  A streamer failure is logged and doesn't fail the run. Verify with `run.test.ts`: the start message posts, both the sink and the streamer get the events, the card closes on success, on failure and on a thrown run, and a streamer error leaves the run going.
- [x] 2.3 Pass `requesterId` and `startText` from every caller:
  - `runCodeChannelStart`;
  - `runCodeChannelFollowUp` (its callers in `changeThreadActions.ts` pass the clicking user);
  - the update run that `forwardToCodeChannelWorker` starts;
  - `runCodeChannelRecording`.

  Add EN/FR start-message keys, with the recording one reading "<user> asked for a recording: <focus>". Verify with the callers' tests and the i18n parity test.
- [x] 2.4 Make `runCodeChannelRecording` post its start message before the run, and drop the first-event "started" post. Build the request from `recordingDelivery`:
  - `"channel"`: `topLevelDelivery: true`;
  - `"thread"`: `threadTs` = the start message's ts;
  - in both modes, `messageTs` = the start message's ts.

  `runInChannel` takes a `resultThreadTs` option, and `postResult` posts in that thread when it is set: a `"thread"` recording passes its start message's ts. Verify with `run.test.ts` cases for both modes (clips and the result top-level, or both in the start message's thread), and with a refused run whose refusal posts as its result. In `src/codeChannels/start.ts`, `forwardToOpenChannel` posts its "asked for" message only when the forward's outcome is not `started_update`; verify with `start.test.ts`.

## 3. Thread-reply context

- [x] 3.1 In `src/codeChannels/frontRoute.ts`, when a message's `thread_ts` differs from its ts, fetch the parent (`conversations.replies`, `limit: 1`, `inclusive: true`). Prefix the turn text with an English block giving the parent's text and file titles. If the fetch fails, run the turn without the block. Verify with `frontRoute` unit tests: a reply under a clip carries the block, a top-level message makes no fetch, and a failed fetch still runs the turn.

## 4. Progress during a recording

- [x] 4.1 When `isRecording(channelId)`, make `progressText` / `/progress` (`commands.ts`) and `code_channel_progress` read `getActiveChange(recordingSessionId(front))`. Report the focus, the running time and the recent step labels. Add EN/FR keys for the `/progress` recording lines; `code_channel_progress` returns them in plain English, like its other result strings. Verify with `progressText`, `commands.test.ts` and `codeChannelProgress` tests: a running recording reads as running, not idle.

## 5. Tester-run records

- [x] 5.1 Add tester-run persistence in `src/changes/persistence.ts`:
  - write and read `worktree-sessions/<branch>/tester-runs/<runId>.json`, read through a permissive zod schema;
  - add an optional run id to `appendExecutionLog` that writes to `<runId>.log`.

  Verify with persistence unit tests: write, update, read back, a malformed file read as missing, and the log path.
- [x] 5.2 In `src/changes/activeState.ts`, give a `kind: "test"` change a `testerRun` (its run id and clips) in `setActiveChange`, and write its record wherever `state.json` is skipped. The record holds the ids, the requester, the channel, the focus, the status, the times, `startMessageTs` (the ref's `threadTs`, which is the request's `messageTs`) and the result. Add `recordTesterRunClip(sessionId, clip)` and `finishTesterRun(sessionId, result)`, and pass the run id to every `appendExecutionLog` of a test change. In `src/changes/workflow.ts` and `src/changes/execution.ts`, pass the run id to the tester path's `appendExecutionLog` calls, and call `finishTesterRun` from `settleTestResult` after the SDK session id is known. Verify with `activeState.test.ts`: a test change writes its record and never touches `state.json`, and an implement change is unchanged; and with the `settleTestResult` tests.
- [x] 5.3 Make `record_and_upload` call `recordTesterRunClip` with `{ title, fileId, permalink, uploadedAt }` after a successful upload. Verify with its unit test.
- [x] 5.4 Add a pass to `scripts/gce-fetch-session.sh` that matches the link against `tester-runs/*.json` of the link's channel: its ts equal to `startMessageTs`, or within 30 s of a clip's `uploadedAt`. It fetches the record, its log and the SDK JSONL. Verify by running it against a recording permalink on the VM after deploy, and by `bash -n` on the script.

## 6. Plan steps off

- [x] 6.1 Stop creating the plan-steps view in `src/codeChannels/open.ts` and stop rebuilding it in `src/tools/worker/updatePlan.ts`, and remove the step parsing and view builders that become unused from `planSteps.ts`. Keep the `code_channel_step` listener and `unresolvedPlanCommentLines`. Verify with `open.test.ts` (no steps view is set) and `updatePlan` tests (only the canvas is updated).
- [x] 6.2 Rewrite the `update_plan` tool description (`src/tools/worker/updatePlan.ts`, registered for code-channel workers at `src/tools/server.ts`): it replaces the plan canvas, and the worker calls it whenever the plan it follows changes. Drop the plan-steps wording. Verify with `updatePlan` tests.

## 7. Integration and docs

- [x] 7.1 Extend `src/codeChannels/codeChannels.integration.test.ts`:
  - a front run posts a start message and gets a card in its thread;
  - a recording in `"channel"` mode uploads with no `thread_ts` and never into the kickoff thread;
  - in `"thread"` mode, it uploads into its start message's thread.
- [x] 7.2 Update the docs:
  - `docs/code-channels.md`: the run threads and the card, `recordingDelivery`, reply context, progress during a recording, and the plan canvas without the steps view;
  - `docs/changes-workflow.md`: tester-run records and logs;
  - the Code channels paragraph of `CLAUDE.md` ("no progress card").

  Verify by reading them against the specs.
- [x] 7.3 Run `npm run check` and `openspec validate code-channel-run-visibility --strict`, both green.
