# Proposal

## Why

A tester run checks the change in a throwaway browser session, then replays every flow in a second session that is the only video delivered. Two recent live runs show what this costs:

- One run spent 1:56 of its 9:20 replaying cases it had already verified.
- In another run the third flow hung for 2:51. The flows that had already passed never reached Slack, because their footage existed only in the demo take that was never recorded.

Recording each flow as its own clip, while it is being verified, removes the replay and keeps each finished flow's footage safe from failures in later flows.

## What Changes

- The tester verifies and records in the same browser session, one session per flow named in the test focus. Closing the session finalizes that flow's clip.
- A clip that came out messy (wrong turns, long detours) is redone by re-running only that flow in a fresh session. A clean take is never re-recorded.
- The separate RECORD replay pass is removed. An optional scouting session (finding a navigation path before recording a flow) stays allowed; its recording is never delivered.
- Each clip is delivered as soon as its flow is done: one `record_and_upload` call per clip with a required, descriptive `title` (for example "Case B: unknown country, button disabled"). The final `report_status` summarizes the verdict per flow and refers to the clips by title.
- `record_and_upload`:
  - drops "call this once" from its description and describes per-clip delivery;
  - makes `title` required;
  - names each uploaded file after its clip, so clips in one thread no longer share a filename;
  - refuses to deliver a recording it has already delivered in the same run (so a forgotten session close can't re-upload the previous clip);
  - returns the path of the recording it delivered.
- The corrective-resume prompt delivers every finished flow clip that was not yet delivered, then reports.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-recording`: "Delivered recording is a verified demo take" is replaced by "Each verified flow is delivered as its own clip" (per-flow clips recorded during verification). "Recording is delivered to the Slack thread" gains per-clip delivery with required titles, distinct filenames and the duplicate-delivery refusal.
- `tester-mode`: "Corrective resume, then loud failure" instructs delivering every finished, undelivered flow clip instead of a single recording.

## Impact

- `src/tester/prompt.ts`: workflow steps 6-8, the closing "Important" rules, the corrective prompt, and the user prompt line about delivering "the recording". Tests in `src/tester/prompt.test.ts`.
- `src/tools/worker/recordAndUpload.ts`: description, required `title`, per-clip filename, per-run delivered set, result payload. Tests in `src/tools/worker/recordAndUpload.test.ts`.
- `data/default_configuration/tool_mapping/clack.json`: the `record_and_upload` label shows the clip title.
- `docs/changes-workflow.md`: the tester lifecycle line.
- No config, schema, i18n or Slack-scope changes. The deliverable gate in `src/changes/execution.ts` is unchanged: one clip upload already passes it.
