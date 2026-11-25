# Tasks

## 1. Context bar

- [x] 1.1 In `src/codeChannels/views.ts`:
  - replace `baseContextBar`, `prContextBar` and `archivedContextBar` with `idleBar(repo, branch, prUrl?)`, `runningBar(repo, branch, prUrl?)` and `archivedContextBar(repo, branch, prUrl?)`, all built on one merged `repo · branch` item (icon `branch`, label cut to 127 characters + `…` above 128);
  - add a `record` action key (icon `globe`) to `CONTEXT_BAR_ACTION_KEYS` and to the idle bar after Read reviews;
  - update callers in `open.ts`, `archive.ts` and `setPrStage`.

  Verify with `views.test.ts` cases for each bar, the 128 cap and the 5-item maximum.
- [x] 1.2 In `runInChannel` (`src/codeChannels/run.ts`), set the running bar before the run and the idle bar, built from the fresh registry entry's `prUrl`, in its `finally`. Verify with `run.test.ts`: both bar calls happen on success, failure and a thrown run, in order.

## 2. Tester run borrowing the change's worker

- [x] 2.1 Add `StartChangeOptions.claimAs` in `src/changes/workflow.ts`. Pass it to `acquireWithStaleClaimFallback` in place of `sessionId`. When it is set, `settleTestResult` skips `pool.release` and leaves the worker claimed. Verify with `workflow.tester.test.ts`: the acquire is called with the `claimAs` id, release is not called, and the active change is set under the run's own `sessionId`.

- [x] 2.2 In `src/changes/activeState.ts`, a change with `kind: "test"` skips `createSessionFolder`, `writeSessionState` and `removeSessionFolder`. It still appends to the execution log. Verify with `activeState.test.ts`: set, update and clear of a test change write nothing to the session folder, and an implement change still does.

## 3. Recording module

- [x] 3.1 Create `src/codeChannels/recordingState.ts` (the in-memory pending map and recording set, no dependencies), `src/codeChannels/record.ts` with `requestRecording(client, entry, requesterId, text?)` (design decision 6), and `runCodeChannelRecording` in `run.ts`. `runCodeChannelRecording`:
  - builds a test `ChangePlan`: `kind: "test"`, the entry's repo and branch, and the text or the change description as the description;
  - calls `startChangeWorkflow` through `runInChannel` with session `<frontSessionId>:record`, `claimAs: frontSessionId` and delivery to the channel with no thread;
  - clears the recording set in a `finally`.

  Add `record.test.ts` (ports mocked) covering every outcome, the derived and claim ids, and that the front session's active change is never written.
- [x] 3.2 In `run.ts`:
  - after a front-session run, run a pending request on success, or clear it with the "ask again" notice on failure or cancel;
  - skip `setPrStage` and the pending check for recordings;
  - `forwardToCodeChannelWorker` returns `"recording"` while one runs.

  Verify with `run.test.ts` cases for success, failure, cancel and forwarding during a recording.
- [x] 3.3 Add the EN/FR i18n keys for the queued, dropped, running, disabled, no-PR, tester-busy and permission notices. Make every caller of `forwardToCodeChannelWorker` handle the `"recording"` outcome:
  - `forward_to_worker`: add the outcome to its existing outcome map.
  - `start.ts` (`forwardToOpenChannel`), `contextActions.ts` (`forwardContextAction`) and `stepsListener.ts` (the Do next and Skip buttons): read the outcome before posting the forwarded-request note. On `"recording"`, post the recording-running notice in its place and forward nothing.

  Verify with the i18n parity test and with `forwardToWorker.test.ts`, `start.test.ts`, `contextActions.test.ts` and `stepsListener.test.ts`.

## 4. Slack surface

- [x] 4.1 Add `record` to `CodeChannelCommandName`, `COMMAND_PATTERN` and the command list registered in `open.ts`. Route `/record <text>` to `requestRecording` in `commands.ts`, mapping each outcome to its notice. Verify with `commands.test.ts`.
- [x] 4.2 Add a boot pass that registers the full command set again for every open code channel, logging failures without blocking boot. Wire it where code-channel setup runs at boot and on soft restart. Verify with a unit test: one `setCommands` per open channel, none for archived ones, and a failure that doesn't throw.
- [x] 4.3 Make Stop in a code channel also stop `<frontSessionId>:record` (`src/slack/handlers/agentSessionStopped.ts`). Verify with `agentSessionStopped.test.ts`.

## 5. Request from a message

- [x] 5.1 Add the `request_recording({ text? })` query tool in `src/tools/codeChannel/`, registered next to `forward_to_worker` (code channel, dev+, ports present, `tester.enabled`). It calls `requestRecording` and returns an English result. Verify with the tool's unit test, the `server.test.ts` gating cases, the inline-budget test and `servedToolSchemas.integration.test.ts`.
- [x] 5.2 Add a line to the code-channel turn instructions so that requests to record go to `request_recording`. Verify with the prompt test that covers code-channel turns.

## 6. Integration and docs

- [x] 6.1 Extend `src/codeChannels/codeChannels.integration.test.ts`: a `/record` during an active run, then a successful run. Assert that the tester run starts with the stored text, posts to the channel, and leaves the front session's change and worker claim unchanged, and that the bar changes from running to idle.
- [x] 6.2 Update `docs/code-channels.md` (bar layout and states, Record, the command, pending requests, the busy state), `docs/changes-workflow.md` (recordings in code channels, `claimAs`) and `docs/tools.md` (`request_recording`). Verify by reading them against the specs.
- [x] 6.3 Run `npm run check` and `openspec validate code-channel-record --strict`, both green.
