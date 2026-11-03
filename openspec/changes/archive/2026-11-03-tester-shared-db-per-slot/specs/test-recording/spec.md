## MODIFIED Requirements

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
