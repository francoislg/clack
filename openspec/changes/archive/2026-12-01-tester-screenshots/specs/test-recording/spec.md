## ADDED Requirements

### Requirement: Screenshots land on the shared volume

The sidecar SHALL write the screenshots it takes to a folder on the shared recordings volume, so Clack can read them without copying them out of the sidecar. A screenshot taken without a file name SHALL land in that folder.

#### Scenario: Screenshot taken during a flow

- **WHEN** the tester takes a screenshot without naming a file
- **THEN** the image file exists under the `recordings` managed root, and the screenshot tool's result names its path

#### Scenario: Screenshots and recordings share the volume

- **WHEN** a run records video and takes screenshots
- **THEN** both kinds of files are under the `recordings` managed root

### Requirement: Screenshots are delivered to the Slack thread

The `upload_screenshots` tool SHALL upload one flow's screenshots, one to ten images, in a single Slack message at the run's destination, under a required title, with a required description posted alongside them. Each file SHALL be inside the recordings volume. The tool SHALL refuse an image it already delivered in the same run and SHALL deliver nothing when any named file is invalid.

#### Scenario: One flow's screenshots

- **WHEN** the tester calls `upload_screenshots` with a title, a description and two image paths from the run
- **THEN** one message at the run's destination carries both images, with the description as its text and the title on the files

#### Scenario: Title or description missing

- **WHEN** `upload_screenshots` is called without a `title` or without a `description`
- **THEN** the call is rejected and nothing is uploaded

#### Scenario: No files or too many files

- **WHEN** `upload_screenshots` is called with an empty file list, or with more than ten files
- **THEN** the call is rejected, naming the one-to-ten limit, and nothing is uploaded

#### Scenario: Same file twice in one call

- **WHEN** one call names the same image twice
- **THEN** the call fails, naming that image, and nothing is uploaded

#### Scenario: File outside the volume

- **WHEN** a named path resolves outside the recordings volume (a `../` hop or an absolute path elsewhere)
- **THEN** the call fails, naming that path, and nothing is uploaded

#### Scenario: Missing or non-image file

- **WHEN** a named file does not exist, or is not a PNG, JPEG or WebP image
- **THEN** the call fails, naming that file, and nothing is uploaded

#### Scenario: Image already delivered

- **WHEN** a named image was delivered earlier in the same run
- **THEN** the call fails, naming that image, and nothing is uploaded

#### Scenario: Upload recorded

- **WHEN** the screenshots are uploaded
- **THEN** each image gains `uploadedAt` in the file ledger, and the result names the delivered files

#### Scenario: Slack upload fails

- **WHEN** the Slack upload fails
- **THEN** the call fails, no image counts as delivered, and a retry can send them

## RENAMED Requirements

- FROM: `### Requirement: Each verified flow is delivered as its own clip`
- TO: `### Requirement: Each verified flow is delivered as a clip, screenshots, or both`

## MODIFIED Requirements

### Requirement: Recordings are retained for a bounded time

Files on the shared volume (`webm` takes, `mp4` transcodes and screenshots) SHALL be deleted by the managed-files retention sweep under the `recordings` root's windows — by default 14 days after upload, 24 hours after creation for a file never uploaded — and never while a tester run is in progress.

#### Scenario: Old uploaded recording

- **WHEN** an `mp4` was uploaded 15 days ago
- **THEN** the next sweep deletes it

#### Scenario: Verify take never uploaded

- **WHEN** a verify-session recording was created 30 hours ago and never uploaded
- **THEN** the next sweep deletes it

#### Scenario: Screenshot never uploaded

- **WHEN** a screenshot was taken 30 hours ago and never uploaded
- **THEN** the next sweep deletes it

#### Scenario: Tester run in progress

- **WHEN** a tester run holds the tester slot during a sweep
- **THEN** no recording or screenshot is deleted in that sweep

### Requirement: Each verified flow is delivered as a clip, screenshots, or both

The tester SHALL verify each flow named in the test focus in its own browser session and deliver it as a clip, as screenshots, or both: a clip by default, screenshots when one state answers the question, both when each adds something. A medium the focus asks for SHALL win. A clip SHALL be delivered once its flow is done; a messy take SHALL be redone alone and not delivered.

#### Scenario: One clip per flow

- **WHEN** the test focus names three flows and each one is verified cleanly on its first take
- **THEN** the run records three browser sessions, one per flow, and delivers three clips
- **AND** no session replays a flow that was already verified

#### Scenario: Focus asks for a screenshot

- **WHEN** the test focus asks for a screenshot of the title screen
- **THEN** the tester delivers that state through `upload_screenshots`, and no clip for it

#### Scenario: Focus asks for a recording

- **WHEN** the test focus asks to record a flow
- **THEN** the tester delivers that flow as a clip

#### Scenario: Simple validation without a stated medium

- **WHEN** a flow's question is answered by one state (a label's text, a page's look) and the focus names no medium
- **THEN** the tester delivers screenshots for that flow

#### Scenario: Interaction without a stated medium

- **WHEN** a flow's question is about a sequence of interactions and the focus names no medium
- **THEN** the tester delivers a clip for that flow

#### Scenario: Clip and screenshot together

- **WHEN** a flow ends on a state worth seeing at full resolution, such as an error message, after an interaction worth watching
- **THEN** the tester may deliver the flow's clip and a screenshot of that state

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
- **THEN** that flow's clip or screenshots are still delivered, and the description states clearly what is broken

#### Scenario: Later flow hangs

- **WHEN** the first two flows were delivered and the third flow's session hangs until the run ends
- **THEN** the first two flows' deliveries are already in the Slack thread, and the narration reports that the third flow was not completed

#### Scenario: Verdict delivered with each clip

- **WHEN** the tester delivers a flow's clip or screenshots
- **THEN** the description gives that flow's verdict and evidence
- **AND** the final `report_status` wrap-up says the run is done and adds only what no delivery covers, without repeating per-flow verdicts

#### Scenario: Undelivered takes stay on disk

- **WHEN** a messy take, a scouting session's recording, or the recording of a flow delivered only as screenshots is left undelivered
- **THEN** the run leaves the file on the shared volume, and only the managed-files retention sweep removes it (the recordings root's never-uploaded window)
