# Design

## Context

See proposal.md (Why). Facts the approach relies on:

- The Playwright sidecar writes one `.webm` per browser session, finalized when the session closes. `record_and_upload` delivers a named `.webm` (`video_file`, confined to the recordings dir) or the newest one by mtime.
- The tester tool set is built once per `executeTest` call (`buildClackTools(workerCtx)`), and the corrective resume reuses the same MCP server instances. State held in the tool's closure therefore lasts for exactly one run, resume included.
- The tester can read the recordings dir (`testerDataAccess`), so it can list takes, but the dir is shared with earlier runs' leftovers until the retention sweep.
- The deliverable gate in `executeTest` passes on the first `record_and_upload` start event; per-clip calls don't change it.
- Every upload today uses the filename `test-recording-<branch>.mp4`, and `title` is optional.

## Goals / Non-Goals

**Goals:**
- No flow is driven twice unless its take was messy.
- A finished flow's clip reaches the thread before the next flow starts.
- `record_and_upload` stays a single-clip tool that can be called many times safely.

**Non-Goals:**
- Merging clips into one video, or posting several files in one Slack message.
- Detecting a "messy" take automatically: the tester judges it.
- Changing the transcode, the sidecar or retention.

## Decisions

### Upload each clip as soon as its flow is done

Per flow: open the browser, verify, close, judge the take, then call `record_and_upload` (or redo the flow). Because the newest recording is always the session just closed, the tester rarely needs `video_file`.

Alternative: collect every clip and upload them all at the end, in one multi-file message. That gives a tidier thread but brings back the failure this change fixes: a hang or timeout in a later flow leaves clean clips on disk and never delivered, unless the corrective resume works. Rejected.

### Required `title`, filename derived from it

`title` becomes required, and the filename is `test-<branch>-<title slug>.mp4`, with a numeric suffix when the slug repeats within the run. Clips in one thread are then told apart by both their title and their filename. The tool-mapping label uses `{title}` ("Uploading clip "{title}"").

Alternative: keep `title` optional and number the clips. Rejected: an untitled clip makes the viewer guess which flow it shows, and the per-flow narration needs a name to point at.

### Per-run delivered set in the tool closure

The tool keeps the set of resolved `.webm` paths it uploaded. When the selected recording is already in the set, the call fails before transcoding, with an error saying to close the current browser session (or pass `video_file`). A call claims its path (and its filename) before its first await, so an overlapping call for the same recording is refused. A failed reserve, transcode or upload releases both, so the recording can be retried. The result includes the delivered recording's path relative to the recordings dir.

This catches the likely mistake in the new flow: calling `record_and_upload` while the next flow's session is still open, which would otherwise re-upload the previous clip as the newest file.

Alternative: persist delivered paths in the file ledger and query it. The ledger tracks the `mp4`, not the source `webm`, and nothing beyond the current run needs the answer. Rejected as more machinery for no extra safety.

### Prompt shape

Steps 6–8 become one loop:
- (optional) scout a path in a session whose recording is never delivered;
- per flow: fresh session → drive and verify it → close → if the take is clean, `record_and_upload` with a descriptive title; if messy, redo only that flow;
- a TARGET MISMATCH still stops the run before any clip is delivered.

The closing rules change from "the demo take is the only part anyone watches" to "each clip is watched; keep each take tight and redo a messy one". Step 10's report gives the verdict per flow and names the clips. The corrective prompt delivers every finished flow's clip not yet delivered, using `video_file` for any that is not the newest.

## Risks / Trade-offs

- [Clips show verification, so they include more hesitation than a rehearsed demo] → the mpdecimate condense still removes idle stretches, and the prompt asks for a redo when a take is messy.
- [The tester redoes too many takes and loses the time saved] → the prompt says to redo only a take with wrong turns or long detours, not one that is merely slow.
- [More messages in the thread] → each clip is titled, and the final report ties them together.
- [The corrective resume lists the shared dir and picks another run's leftover] → it can only pick it by name, and the result names what it delivered; the dir is normally scoped to one run at a time (`maxConcurrent` default 1). Accepted.

## Migration Plan

Code-only, takes effect on the next deploy. Rollback is reverting the commit. No config, state or manifest change.
