# Spec Delta

## ADDED Requirements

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

#### Scenario: Feature verified working

- **WHEN** a flow's session confirms the change behaves as intended
- **THEN** that flow's clip is a focused walkthrough of the working behavior

#### Scenario: Feature verified broken

- **WHEN** a flow's session shows the change failing
- **THEN** that flow's clip is still delivered, and the final narration states clearly what is broken

#### Scenario: Later flow hangs

- **WHEN** the first two flows were delivered and the third flow's session hangs until the run ends
- **THEN** the first two clips are already in the Slack thread, and the narration reports that the third flow was not completed

#### Scenario: Verdict narrated per flow

- **WHEN** the tester finishes the run
- **THEN** its `report_status` narration gives the verdict and evidence for each flow and refers to each delivered clip by its title

#### Scenario: Undelivered takes stay on disk

- **WHEN** a messy take or a scouting session's recording is left undelivered
- **THEN** the run leaves the file on the shared volume, and only the managed-files retention sweep removes it (the recordings root's never-uploaded window)

## MODIFIED Requirements

### Requirement: Recording is delivered to the Slack thread

The `record_and_upload` tool SHALL upload one finished clip per call as an `mp4` to the originating Slack thread via the existing `filesUploadV2` path, under a required title and a filename unique to that clip. It SHALL refuse a recording it already delivered in the same run. GitHub delivery is NOT part of this capability: a request for it SHALL be declined with an explanation while the Slack upload still proceeds.

#### Scenario: Upload to Slack thread

- **WHEN** the request targets Slack
- **THEN** the `mp4` is uploaded to the originating thread via `filesUploadV2`, titled with the call's `title`

#### Scenario: Title is required

- **WHEN** `record_and_upload` is called without a `title`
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

## REMOVED Requirements

### Requirement: Delivered recording is a verified demo take

**Reason**: The tester no longer replays verified flows in a separate demo session; each flow is recorded while it is verified and delivered as its own clip.

**Migration**: Covered by "Each verified flow is delivered as its own clip". Nothing to migrate: recordings are transient and the change only affects new tester runs.
