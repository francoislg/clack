# Spec Delta

## MODIFIED Requirements

### Requirement: Corrective resume, then loud failure

On a tripped deliverable gate, the harness SHALL resume the same SDK session once (via the existing `resumeSessionId` mechanism), with the same toolbelt and MCP servers, a reduced timeout (the smaller of 15 minutes and the configured tester timeout), and a corrective prompt instructing Claude to finish now — close the browser session, deliver each finished flow clip not yet delivered via `record_and_upload`, and narrate via `report_status`.

#### Scenario: App stays up between the initial run and the resume

- **WHEN** the gate trips and the corrective resume starts
- **THEN** no app-process teardown has occurred between the initial run and the corrective resume

#### Scenario: Corrective resume delivers

- **WHEN** the gate trips and the resumed session calls `record_and_upload` and/or `report_status`
- **THEN** the run completes successfully and the thread receives the deliverables

#### Scenario: Corrective prompt covers every finished flow

- **WHEN** the corrective prompt is built
- **THEN** it tells Claude to deliver each finished flow's clip that was not yet delivered, one `record_and_upload` call per clip, and to skip delivery and say so when no usable clip exists

#### Scenario: Corrective resume also fails to deliver

- **WHEN** the gate trips and the resumed turn ends without calling either deliverable tool
- **THEN** `executeTest` returns failure with an error explaining the run ended without delivering, and the failure is posted to the thread

#### Scenario: Session cannot be resumed

- **WHEN** the gate trips and the SDK wrapper falls back to a fresh session because the original session is missing
- **THEN** the harness abandons the corrective attempt and fails loudly with the same error path

#### Scenario: Only one corrective attempt

- **WHEN** a corrective resume has already been attempted for a run
- **THEN** no further resumes are attempted regardless of outcome
