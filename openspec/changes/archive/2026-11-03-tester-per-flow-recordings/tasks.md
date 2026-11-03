# Tasks

## 1. record_and_upload delivers one titled clip per call

- [x] 1.1 In `src/tools/worker/recordAndUpload.test.ts`, replace the hand-rolled `getSlackClient` stub and its `uploads` capture array with `createSlackClientMock()` (`src/slack/testSlackClient.ts`), asserting uploads through `client.filesUploadV2` mock calls; type `RecordAndUploadDeps.getSlackClient` from the real client instead of the narrowed `RecordingUploader` interface. Verify: the existing tests pass unchanged in what they claim (`npm run test:related -- src/tools/worker/recordAndUpload.ts`).
- [x] 1.2 Make `title` required and rewrite the tool description: one call per finished flow clip, called right after that flow's browser session closes; no "call this once". Verify: a test asserts a call without `title` is rejected before any transcode, and `src/tools/servedToolSchemas.integration.test.ts` still passes.
- [x] 1.3 Derive the uploaded filename from the title (`test-<branch>-<title slug>.mp4`, numeric suffix when a slug repeats in the run). Verify: tests cover the slug, branch slashes, and two clips with the same title getting distinct filenames.
- [x] 1.4 Keep a per-tool-instance set of delivered `.webm` paths: refuse a recording already in the set (named or newest) with an error telling the tester to close the current session or pass `video_file`, claim the path before the first await and release it when delivery fails, and return the delivered recording's path relative to the recordings dir. Verify: tests cover second call on the same newest file → error with no transcode or upload; a failed upload → retry succeeds; two different recordings → both delivered; the result's path field.
- [x] 1.5 Change the `record_and_upload` entry in `data/default_configuration/tool_mapping/clack.json` to show the clip title (EN + FR). Verify: the tool-mapping tests pass (`npm run test:related -- data/default_configuration/tool_mapping/clack.json` or the mapping loader's test).

## 2. Tester prompt records per flow

- [x] 2.1 Rewrite `TESTER_SYSTEM_PROMPT` in `src/tester/prompt.ts`: the opening line, steps 6–8 as one per-flow loop (optional undelivered scouting session; per flow: fresh session → verify → close → clean take goes to `record_and_upload` with a descriptive title, messy take is redone alone), the TARGET MISMATCH stop kept before any delivery, the report step giving the verdict per flow by clip title, and the closing rules (keep each take tight; redo only a messy one). Verify: `src/tester/prompt.test.ts` replaces the "verify phase and recorded demo take" test with assertions on the per-flow loop, the redo rule and the per-flow report, and asserts the prompt no longer contains "RECORD — the demo take".
- [x] 2.2 Update `buildTesterCorrectivePrompt` to deliver each finished flow clip not yet delivered (one call per clip, `video_file` for any that is not the newest, skip and say so when none is usable), and the user prompt line to "deliver each flow's clip with record_and_upload". Verify: prompt tests assert the new corrective wording; `src/changes/execution.tester.test.ts` still passes.
- [x] 2.3 Update the tester lifecycle line in `docs/changes-workflow.md` (drive → per-flow clips, each delivered by `record_and_upload`). Verify: the doc reads as the current behavior and mentions no demo take.

## 3. Integration check

- [x] 3.1 Run `npm run check` and verify every gate passes.
- [x] 3.2 Run `openspec validate tester-per-flow-recordings --strict` and verify it passes.

## Workflow follow-up

- After deploy, trigger a tester run on a PR with two or more flows and check that the thread gets one titled clip per flow and no replay session.
- Archive the change with its implementation commit.
