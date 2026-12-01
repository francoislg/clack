# Design

## Context

- The Playwright MCP sidecar (`mcr.microsoft.com/playwright/mcp`, pinned in `docker-compose.tester.yml` and mirrored by `scripts/gce-deploy.sh` as a `docker run`) mounts the recordings folder at `/recordings` and reads `docker/clack-playwright/config.json`. That config only sets `browser.contextOptions.recordVideo` (dir `/recordings`), so every browser context is recorded.
- `browser_take_screenshot` with no `filename` saves `page-<timestamp>.<ext>` into the MCP's output directory and also returns the image inline to Claude. With no `outputDir` configured, that directory is `.playwright-mcp` under the sidecar's working directory, or under the OS temp dir, inside the container, where Clack cannot see it.
- `record_and_upload` (`src/tools/worker/recordAndUpload.ts`) is the only delivery tool. It uploads with `filesUploadV2` to `ctx.channelId`, using `thread_ts` unless `ctx.topLevel`. That one rule covers thread runs and both `codeChannels.recordingDelivery` modes.
- The deliverable gate (`src/changes/execution.ts`) matches tool-start event names by suffix.
- Tester run records (`TesterRunRecord.clips`, `src/changes/persistence.ts`) are read by a loose gate schema that checks only `runId`, `sessionId` and `branch`. `scripts/gce-fetch-session.sh` finds a record by any `uploadedAt` within 30 s of a permalink's ts.
- `markUploaded` tags a file the ledger has never seen (createdAt = mtime), so sidecar-written screenshots need no reservation.

## Goals / Non-Goals

**Goals:**
- A screenshot taken in a tester run can be delivered to the run's Slack destination with a title and description.
- The tester chooses clip, screenshots or both per flow. Neither the request nor config chooses.

**Non-Goals:**
- Turning video recording off for a run. Every context is still recorded, and a flow delivered only as screenshots leaves an undelivered take that the 24h never-uploaded window removes. Turning it off per run would mean dropping `recordVideo` and having video flows start their own recording (`browser_start_video`, present in the pinned version), which changes every video run. That is a separate change.
- GitHub delivery of images.
- Showing screenshots on the Home Tab or in summaries.

## Decisions

### D1. Sidecar `outputDir` = `/recordings/screenshots`

Set `outputDir` in `docker/clack-playwright/config.json`. A screenshot without `filename` lands at `<recordingsDir>/screenshots/page-….png` on Clack's side, inside the `recordings` managed root. Its retention, sweep and live-run protection then come with no extra code.

*Alternative:* a separate managed root for screenshots. It would need a new config key, a new mount and a new retention entry for files of the same lifetime. Rejected.

*Alternative:* have the tester pass `filename`. The MCP resolves a `filename` against its workspace root, not the output dir, and checks it against both roots. That is more fragile than the default name. The prompt tells the tester to omit it.

### D2. One tool per flow's screenshots: `upload_screenshots`

Arguments: `title` (required), `description` (required), `files` (array of 1–10 paths). One Slack message is posted, through `filesUploadV2` with `file_uploads` and `initial_comment`, to the same destination rule as `record_and_upload` (`ctx.channelId`, plus `thread_ts` unless `ctx.topLevel`). Filenames follow the clip naming (`test-<branch>-<title-slug>[-n].<ext>`, with an index when there are several images) and stay unique across the run.

Paths: the screenshot tool reports the sidecar path (`/recordings/screenshots/page-….png`). The tool accepts that form by mapping the `/recordings/` prefix (the sidecar's fixed mount, a named constant shared with the error messages) onto a path relative to the root. It also accepts a path relative to `recordingsDir`. Containment and existence go through the managed-files helper `resolveInRoot(findRoot(getManagedRoots(config), "recordings"), rel)` (`src/managedFiles/roots.ts`), which realpaths both sides. Only `.png`, `.jpg`, `.jpeg` and `.webp` are accepted. A call with an empty list, more than 10 files, or the same file twice is refused. Every file is checked before anything uploads, so a bad file means nothing is sent.

The 10-file cap is Clack's own. Slack's `files.completeUploadExternal` documents no per-call file count. Ten images is already more than one flow needs, and it keeps a message readable.

The tool keeps a per-run `delivered` set keyed by real path. Images are claimed before the first await and released on failure, like `record_and_upload`. After the upload, each file is `markUploaded` with the file id and permalink Slack returns for it.

*Alternative:* add `images` to `record_and_upload`. That mixes the transcode path with a plain upload and makes `video_file` optional in a confusing way. Rejected: the shared code is the destination rule and the filename slug, which get extracted instead (D4).

*Alternative:* "newest N screenshots" when `files` is omitted. Screenshots from scouting or inspection would get delivered. Explicit paths keep the tester's choice visible.

### D3. The tester prompt leans by medium; requests carry intent in the focus

`TESTER_SYSTEM_PROMPT` step 6/7 becomes "verify, then deliver": a clip by default; screenshots when one state answers the flow's question; both when the end state is worth a still after an interaction worth watching. A medium the test focus names wins. A screenshot-only flow still runs in its own session (video is recorded regardless), but its take need not be clean. `buildTesterUserPrompt` and the corrective prompt name both tools.

`run_test.test_focus` and `request_recording.text` descriptions tell Claude to keep the requester's wording about what to see ("a screenshot of…", "record…"). `run_test`'s tool description says the run delivers clips and/or screenshots. No media argument: the user chose to steer through instructions, and an argument would duplicate what the focus already says.

### D4. Shared helpers extracted from `record_and_upload`

The destination rule (`channel_id` + optional `thread_ts`) and the title slug move into a small module beside both tools (`src/tools/worker/testerDelivery.ts`), with its own unit test. Both tools import it. No re-export.

### D5. Record entries gain a kind

`TesterRunClip` gains `kind?: "video" | "screenshots"` and, for screenshots, `files?: { fileId?: string; permalink?: string }[]`. Its own `permalink` is the first image's. A missing `kind` reads as video, so existing records stay valid, and the loose gate schema is unchanged. `recordTesterRunClip` is reused. The name stays `clip`, since a rename would touch persisted files for no behavior change.

### D6. Gate and label

The gate adds `upload_screenshots` to the suffix match. `data/default_configuration/tool_mapping/clack.json` gets a label ("Uploading screenshots \"{title}\"" / FR). `codeChannels.cmd_record_desc` (EN/FR) mentions screenshots. `request_recording`'s `started` outcome message says "its clips or screenshots post in this channel."

## Risks / Trade-offs

- [Pinned sidecar version] → Checked against the published `@playwright/mcp@0.0.83` package: its config type has `outputDir` ("the directory for automatically named output files, for example a screenshot taken without an explicit file name") and `outputMaxSize`, and `browser_take_screenshot` without `filename` saves `page-{timestamp}.{ext}` there. `--output-max-size` evicting old screenshots is harmless (they're small, and the cap is 2 GB).
- [Sidecar keeps its old config until it restarts] → `gce-deploy.sh` already restarts the sidecar when the config file's content changes. Locally, restart with `docker compose -f docker-compose.tester.yml up -d`.
- [Sidecar files are owned by the sidecar user] → The VM folder is setgid with Clack's group and mode 2770, so Clack can read the new `screenshots/` subfolder the MCP creates. Confirm on the first live run.
- [More than 10 screenshots for one flow] → The tool refuses the call and its error says to split the set over several calls.
- [Tester over-delivers both media] → The prompt makes "both" the exception and ties it to a concrete case.

## Migration Plan

Ship code and config together. A deploy restarts the sidecar because the config changed. No state migration (D5 is additive). To roll back, revert the commit. Screenshots already on the volume age out under the normal retention.
