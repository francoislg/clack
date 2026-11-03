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

### Requirement: Recording is produced as an mp4

The recording SHALL be captured headlessly (no display server) by the MCP's own browser session and written to a volume shared by the sidecar and main containers — the `recordings` managed root. Playwright's native `webm` output SHALL be transcoded to `mp4` via ffmpeg in the main container (reading from the shared volume) before upload, so the artifact plays inline reliably in Slack.

#### Scenario: mp4 path comes from the managed-files API

- **WHEN** the transcode writes the `mp4`
- **THEN** its path is obtained through the managed-files `reservePath` API so the output is tagged at creation
- **AND** a successful upload is recorded in the file ledger

#### Scenario: Transcode condenses idle video

- **WHEN** the transcode runs
- **THEN** a first ffmpeg pass (`freezedetect`) finds the stretches where the page does not visibly change for at least 4 seconds
- **AND** the transcode keeps the first second of each such stretch and drops the rest; every remaining frame keeps its own timing, shifted back by the time cut before it, so playback is never sped up
- **AND** both durations are fixed, implementation-tuned constants — not user-configurable

#### Scenario: Session recorded and transcoded

- **WHEN** a tester run drives the app to completion
- **THEN** a `webm` recording is captured and transcoded to `mp4` before upload
- **AND** the `mp4` has a ledger entry from creation, and gains `uploadedAt` once uploaded

#### Scenario: Idle stretches are condensed

- **WHEN** the recorded session contains a stretch without visible change shorter than 4 seconds
- **THEN** the transcoded `mp4` keeps it whole, and every stretch with activity plays at normal speed

#### Scenario: Recording or transcode fails

- **WHEN** the recording cannot be captured or the `webm→mp4` transcode fails
- **THEN** no corrupted artifact is uploaded and the failure is narrated via `report_status`

### Requirement: Recording is delivered to the Slack thread

The `record_and_upload` tool SHALL upload one finished clip per call as an `mp4` to the originating Slack thread via the existing `filesUploadV2` path, under a required title, with a required description posted alongside it, and a filename unique to that clip. It SHALL refuse a recording it already delivered in the same run. GitHub delivery is NOT part of this capability: a request for it SHALL be declined with an explanation while the Slack upload still proceeds.

#### Scenario: Upload to Slack thread

- **WHEN** the request targets Slack
- **THEN** the `mp4` is uploaded to the originating thread via `filesUploadV2`, titled with the call's `title`, with the call's `description` as the message posted with the file

#### Scenario: Title is required

- **WHEN** `record_and_upload` is called without a `title`
- **THEN** the call is rejected and nothing is transcoded or uploaded

#### Scenario: Description is required

- **WHEN** `record_and_upload` is called without a `description`
- **THEN** the call is rejected and nothing is transcoded or uploaded

#### Scenario: Clips get distinct filenames

- **WHEN** a run delivers several clips to the same thread
- **THEN** each uploaded file has a filename derived from its own title, and no two clips of the run share a filename

#### Scenario: Newest recording is used when no file is named

- **WHEN** `record_and_upload` is called without `video_file`
- **THEN** it delivers the most recently modified recording on the shared volume, which is the most recently closed session

#### Scenario: Recording already delivered

- **WHEN** the selected recording (named or newest) was already delivered earlier in the same run, for example because the next flow's session was not closed
- **THEN** the call fails with an error telling the tester to close the current session or name the recording, and nothing is uploaded

#### Scenario: Delivered recording is reported

- **WHEN** a clip is uploaded
- **THEN** the tool result names the recording it delivered, so the tester can tell which takes remain undelivered

#### Scenario: Slack upload fails

- **WHEN** `filesUploadV2` fails (network error, file-size limit)
- **THEN** the error is narrated via `report_status` and the run reports that clip as not delivered
- **AND** the recording is not counted as delivered, so a retry can send it

#### Scenario: GitHub delivery requested

- **WHEN** the request asks for the video to be delivered to GitHub
- **THEN** the tool declines with an explanation that delivery is Slack-only (the REST API cannot attach video to a PR/issue comment), and the clip is still uploaded to the Slack thread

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

### Requirement: Each verified flow is delivered as its own clip

The tester SHALL verify and record each flow named in the test focus in its own browser session, so closing that session finalizes the flow's clip. Verification and recording happen in the same session: a flow is never replayed only to be recorded. A clean take SHALL be delivered as soon as its flow is done; a messy take SHALL be redone by re-running only that flow in a fresh session, and the messy take SHALL NOT be delivered.

#### Scenario: One clip per flow

- **WHEN** the test focus names three flows and each one is verified cleanly on its first take
- **THEN** the run records three browser sessions, one per flow, and delivers three clips
- **AND** no session replays a flow that was already verified

#### Scenario: Messy take is redone alone

- **WHEN** the take for the second of three flows contains wrong turns or long detours
- **THEN** the tester re-runs only the second flow in a fresh session and delivers that take
- **AND** the first and third flows' takes are not re-recorded, and the messy take is not delivered

#### Scenario: Scouting session is never delivered

- **WHEN** the tester opens a session only to find a navigation path before recording a flow
- **THEN** that session's recording is not delivered and the flow is recorded in its own fresh session

#### Scenario: Waits follow the page, not the clock

- **WHEN** a flow's next step depends on the page reacting (a search result, a response, a navigation)
- **THEN** the tester waits for that condition (the text or element, the network response, the URL)
- **AND** it does not pause for a fixed time

#### Scenario: Feature verified working

- **WHEN** a flow's session confirms the change behaves as intended
- **THEN** that flow's clip is a focused walkthrough of the working behavior

#### Scenario: Feature verified broken

- **WHEN** a flow's session shows the change failing
- **THEN** that flow's clip is still delivered, and its description states clearly what is broken

#### Scenario: Later flow hangs

- **WHEN** the first two flows were delivered and the third flow's session hangs until the run ends
- **THEN** the first two clips are already in the Slack thread, and the narration reports that the third flow was not completed

#### Scenario: Verdict delivered with each clip

- **WHEN** the tester delivers a flow's clip
- **THEN** the clip's description gives that flow's verdict and evidence
- **AND** the final `report_status` wrap-up says the run is done and adds only what no clip covers, without repeating per-flow verdicts

#### Scenario: Undelivered takes stay on disk

- **WHEN** a messy take or a scouting session's recording is left undelivered
- **THEN** the run leaves the file on the shared volume, and only the managed-files retention sweep removes it (the recordings root's never-uploaded window)
