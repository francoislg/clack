# test-recording Specification

## Purpose

Covers how a tester run drives a headless browser in an isolated Playwright sidecar, verifies a change before recording a demo take, transcodes the recording to mp4, and delivers it to the originating Slack thread. It also covers sidecar misconfiguration errors and the bounded retention of recordings.

## Requirements

### Requirement: Browser driving runs in an isolated sidecar

The tester SHALL drive a headless browser via the official Playwright MCP server running inside a separate, opt-in sidecar container, exposed over HTTP and registered as a remote MCP server for tester runs only. Clack's main image SHALL carry no Playwright footprint (no browser binaries, no Playwright client).

#### Scenario: Network reachability

- **WHEN** a tester run drives the browser
- **THEN** the sidecar is reachable from the main container over a shared network
- **AND** the worktree's dev server listens on an interface reachable from the sidecar (not localhost-only) so the browser can drive it

#### Scenario: Sidecar deployed and reachable

- **WHEN** the tester feature is enabled and the Playwright sidecar is running
- **THEN** the tester connects to the sidecar, drives the browser against the worktree dev server, and records the session

#### Scenario: Sidecar not deployed

- **WHEN** the tester feature is enabled but the sidecar is unreachable
- **THEN** the run aborts at startup with a clear status message (before booting the app), no partial/broken artifact is produced, and worker/query modes are unaffected

### Requirement: Delivered recording is a verified demo take

The tester SHALL verify the change in a throwaway browser session BEFORE recording the deliverable: the run first explores and confirms the behavior under test (gathering evidence from page snapshots, console, and network), closes that browser session, then reopens the browser for a deliberate demo walkthrough of exactly what was verified.

#### Scenario: Uploaded video covers only the demo

- **WHEN** the sidecar records the run, per browser context
- **THEN** the uploaded video covers only the demo session — not the exploration
- **AND** when verification shows the feature broken, the demo take is a clean, minimal reproduction of the failure

#### Scenario: Verify-phase evidence and leftover take

- **WHEN** the verify phase completes
- **THEN** its evidence is narrated via `report_status`
- **AND** the verify session's recording file is left on the shared volume by the run, and is removed later only by the managed-files retention sweep (the recordings root's never-uploaded window)

#### Scenario: Feature verified working

- **WHEN** the verify session confirms the change behaves as intended
- **THEN** the tester closes the verify session, records a focused demo walkthrough in a fresh browser session, and uploads only that demo recording

#### Scenario: Feature verified broken

- **WHEN** the verify session shows the change failing
- **THEN** the demo take is a minimal reproduction of the failure, the recording is still uploaded, and the narration states clearly what is broken

#### Scenario: Verify take is not the uploaded video

- **WHEN** both the verify session and the demo session have produced recordings on the shared volume
- **THEN** `record_and_upload` delivers the demo take — selected as the most recently modified recording on the shared volume, which is the most recently closed context — and the verify take remains on disk, not uploaded, until the retention sweep removes it

#### Scenario: Demo session produces no recording

- **WHEN** the verify session recorded but the demo session fails to produce a recording (run error, timeout, or the demo browser was never closed)
- **THEN** `record_and_upload` degrades to delivering the newest recording available (the verify take — pre-change whole-session behavior), and the narration reports what happened rather than failing the run

### Requirement: Recording is produced as an mp4

The recording SHALL be captured headlessly (no display server) by the MCP's own browser session and written to a volume shared by the sidecar and main containers — the `recordings` managed root. Playwright's native `webm` output SHALL be transcoded to `mp4` via ffmpeg in the main container (reading from the shared volume) before upload, so the artifact plays inline reliably in Slack.

#### Scenario: mp4 path comes from the managed-files API

- **WHEN** the transcode writes the `mp4`
- **THEN** its path is obtained through the managed-files `reservePath` API so the output is tagged at creation
- **AND** a successful upload is recorded in the file ledger

#### Scenario: Transcode condenses idle video

- **WHEN** the transcode runs
- **THEN** near-duplicate frames (frozen stretches between browser actions) are dropped and the remaining frames re-timed, bounded by a pace floor (a maximum consecutive-drop count) so held states remain briefly visible and the playback stays human-followable
- **AND** the pace floor is a fixed, implementation-tuned constant — not user-configurable
- **AND** the mp4's duration therefore tracks on-screen activity, not the session's wall-clock time

#### Scenario: Session recorded and transcoded

- **WHEN** a tester run drives the app to completion
- **THEN** a `webm` recording is captured and transcoded to `mp4` before upload
- **AND** the `mp4` has a ledger entry from creation, and gains `uploadedAt` once uploaded

#### Scenario: Idle stretches are condensed

- **WHEN** the recorded session contains stretches where the page does not visibly change
- **THEN** the transcoded `mp4` compresses those stretches per the pace floor, and periods of real activity play at normal speed

#### Scenario: Recording or transcode fails

- **WHEN** the recording cannot be captured or the `webm→mp4` transcode fails
- **THEN** no corrupted artifact is uploaded and the failure is narrated via `report_status`

### Requirement: Recording is delivered to the Slack thread

The `record_and_upload` tool SHALL upload the finished `mp4` to the originating Slack thread via the existing `filesUploadV2` path. GitHub delivery is NOT part of this capability (deferred to a follow-up change) — a request to deliver the video to GitHub SHALL be declined with an explanation (noting that the REST API cannot attach video to a PR/issue comment, and branch-commit/release-asset delivery is planned as a follow-up), while the Slack upload still proceeds.

#### Scenario: Upload to Slack thread

- **WHEN** the request targets Slack
- **THEN** the `mp4` is uploaded to the originating thread via `filesUploadV2`

#### Scenario: Slack upload fails

- **WHEN** `filesUploadV2` fails (network error, file-size limit)
- **THEN** the error is narrated via `report_status` and the run reports the recording as not delivered

#### Scenario: GitHub delivery requested

- **WHEN** the request asks for the video to be delivered to GitHub
- **THEN** the tool declines with an explanation that v1 delivery is Slack-only, and the video is still uploaded to the Slack thread

### Requirement: Sidecar misconfiguration surfaces as a configuration error

A misconfigured sidecar endpoint or a missing shared recordings volume SHALL surface as a clear configuration error narrated via `report_status`, not an obscure protocol failure or a silently absent artifact. (Playwright client/browser version drift is structurally impossible — both live together in the sidecar.)

#### Scenario: Recording volume not mounted

- **WHEN** a run completes but the recording cannot be found on the shared volume
- **THEN** the failure is narrated via `report_status` as a configuration error naming the expected volume path, and no upload is attempted

### Requirement: Recordings are retained for a bounded time

Recordings on the shared volume (`webm` takes and `mp4` transcodes) SHALL be deleted by the managed-files retention sweep under the `recordings` root's windows — by default 14 days after upload, 24 hours after creation for a take never uploaded — and never while a tester run is in progress.

#### Scenario: Old uploaded recording

- **WHEN** an `mp4` was uploaded 15 days ago
- **THEN** the next sweep deletes it

#### Scenario: Verify take never uploaded

- **WHEN** a verify-session recording was created 30 hours ago and never uploaded
- **THEN** the next sweep deletes it

#### Scenario: Tester run in progress

- **WHEN** a tester run holds the tester slot during a sweep
- **THEN** no recording is deleted in that sweep
