# Proposal

## Why

A tester run delivers only video clips. Many requests ask to see a single state ("show me a screenshot of the title screen"), and a clip is a slow way to look at one frame. The tester already takes screenshots to inspect pages, but the files stay inside the sidecar container and nothing delivers them.

## What Changes

- The Playwright sidecar writes its output files (screenshots) to the shared recordings volume, so Clack can read them.
- A new tester tool, `upload_screenshots`, uploads one flow's screenshots (one or more images) to the run's Slack destination in a single message, with a required title and description. It is always available beside `record_and_upload`.
- The tester picks each flow's medium. A clip stays the default. Screenshots are for simple validations, where one state answers the question (a page's look, a label, an end state). A flow may get both when each adds something. Anything the test focus explicitly asks for wins.
- `run_test`'s and `request_recording`'s descriptions tell Claude to carry over what the requester asked to see ("a screenshot of…", "record…") into the focus. Neither tool gains a media argument.
- The deliverable gate and the corrective resume accept `upload_screenshots` as a deliverable, like `record_and_upload`.
- A tester run's record lists delivered screenshot sets beside its clips.
- Screenshots live in the `recordings` managed root under its existing retention.
- The code-channel Record action and `/record` use the same tester run, so screenshots post where clips post (`codeChannels.recordingDelivery`). `/record`'s description mentions screenshots.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-recording`: the sidecar's output files land on the shared volume; screenshots are delivered through `upload_screenshots`; each flow is delivered as a clip, screenshots, or both, with a clip as the default.
- `tester-mode`: the toolbelt includes `upload_screenshots`; the deliverable gate and corrective resume count it; `run_test`'s focus carries the requested medium; the run record lists screenshot deliveries.
- `code-channel-recording`: a recording's screenshots post where its clips post; the request tool carries a screenshot request in its text.

## Impact

- `docker/clack-playwright/config.json` (`outputDir`), mirrored by `scripts/gce-deploy.sh` (it mounts the same config). It takes effect on the next sidecar restart.
- New `src/tools/worker/testerDelivery.ts` (+ unit test) holding the Slack destination rule and filename logic extracted from `src/tools/worker/recordAndUpload.ts`, which now imports them.
- New `src/tools/worker/uploadScreenshots.ts` (+ unit test); registration in `src/tools/server.ts` (`buildTesterTools`), `src/tools/types.ts` / `src/tools/context.ts` as needed; label in `data/default_configuration/tool_mapping/clack.json`.
- `src/changes/execution.ts` (deliverable gate), `src/tester/prompt.ts` (workflow, corrective prompt, user prompt).
- `src/changes/persistence.ts` / `src/changes/activeState.ts` (`TesterRunClip` gains an optional media kind and file list; graceful reader stays permissive).
- `src/tools/actions/runTest.ts`, `src/tools/codeChannel/requestRecording.ts` (descriptions, outcome message), `src/i18n/strings/{en,fr}.ts` (`codeChannels.cmd_record_desc`).
- No change to `src/codeChannels/**`. No new Slack scope (`files:write` already covers the upload).
