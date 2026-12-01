## MODIFIED Requirements

### Requirement: run_test test_focus is steered by provenance

The `test_focus` argument's description SHALL instruct Claude to describe WHAT to exercise (flows, pages, behaviors), to include details the user stated in the conversation, including the medium they asked to see (a screenshot, a recording), and SHALL instruct Claude NOT to copy boot/setup knowledge obtained from recalled memories into the field.

#### Scenario: Why provenance decides what goes into test_focus

- **WHEN** Claude composes `test_focus`
- **THEN** user-stated details belong there because the tester cannot see the Slack thread
- **AND** recalled setup notes stay out because the tester receives them directly through prompt injection, where they remain advisory and self-correcting, whereas `test_focus` lands in the operator-authoritative request description

#### Scenario: Requested screenshot carried into the focus

- **WHEN** a dev+ user asks "show me a screenshot of the title screen on this PR"
- **THEN** Claude stages `run_test` with a `test_focus` that asks for a screenshot of the title screen
- **AND** `run_test` takes no separate media argument

### Requirement: Tester toolbelt is strictly less privileged than a worker

The tester execution mode SHALL expose a distinct, gated tool set that omits all code-mutating and PR-mutating worker tools (`git_push`, `ensure_pr`, `merge_pr`, `close_pr`). It SHALL include `report_status`, `record_and_upload` and `upload_screenshots`, with the official Playwright MCP attached for the run as the browser-driving surface. Git access within a tester run SHALL be read-only.

#### Scenario: Git stays read-only in tester mode

- **WHEN** a tester run uses git
- **THEN** read operations (log, diff, status) remain available via Bash
- **AND** mutations are blocked: no authenticated push remote is refreshed for the run and the worker Bash guard rejects mutating git commands

#### Scenario: PR-mutating tools absent in tester mode

- **WHEN** a tester run is executing
- **THEN** `git_push`, `ensure_pr`, `merge_pr`, and `close_pr` are not present in the available tool set

#### Scenario: Recording tool present in tester mode

- **WHEN** a tester run is executing
- **THEN** `record_and_upload` is available, the Playwright MCP tools are attached, and `report_status` is available for progress

#### Scenario: Screenshot tool present in tester mode

- **WHEN** a tester run is executing
- **THEN** `upload_screenshots` is available beside `record_and_upload`

### Requirement: Tester deliverable gate

A tester run whose SDK query ends successfully WITHOUT having called `record_and_upload`, `upload_screenshots` or `report_status` SHALL NOT be treated as a completed run. The harness MUST detect this case by observing tool-use events from the run's event stream (no instrumentation inside the tools) and trigger the corrective-resume path. A run that called at least one of the deliverable tools passes the gate unchanged.

#### Scenario: Run ends with no deliverables

- **WHEN** the tester SDK query returns success and none of `record_and_upload`, `upload_screenshots` or `report_status` appeared in the run's tool-use events
- **THEN** `executeTest` does not return success and initiates exactly one corrective resume of the SDK session

#### Scenario: Report-only run passes the gate

- **WHEN** the tester reported a boot or seed failure via `report_status` and stopped without recording
- **THEN** the gate does not trip and the run completes

#### Scenario: Recording delivered

- **WHEN** the tester called `record_and_upload` during the run
- **THEN** the gate does not trip

#### Scenario: Screenshots delivered

- **WHEN** the tester called only `upload_screenshots` during the run
- **THEN** the gate does not trip

### Requirement: Corrective resume, then loud failure

On a tripped deliverable gate, the harness SHALL resume the same SDK session once (via the existing `resumeSessionId` mechanism), with the same toolbelt and MCP servers, a reduced timeout (the smaller of 15 minutes and the configured tester timeout), and a corrective prompt instructing Claude to finish now — close the browser session, deliver each finished flow not yet delivered via `record_and_upload` or `upload_screenshots`, and narrate via `report_status`.

#### Scenario: App stays up between the initial run and the resume

- **WHEN** the gate trips and the corrective resume starts
- **THEN** no app-process teardown has occurred between the initial run and the corrective resume

#### Scenario: Corrective resume delivers

- **WHEN** the gate trips and the resumed session calls `record_and_upload`, `upload_screenshots` and/or `report_status`
- **THEN** the run completes successfully and the thread receives the deliverables

#### Scenario: Corrective prompt covers every finished flow

- **WHEN** the corrective prompt is built
- **THEN** it tells Claude to deliver each finished flow not yet delivered, one `record_and_upload` call per clip or one `upload_screenshots` call per flow's screenshots, and to skip delivery and say so when nothing usable exists

#### Scenario: Corrective resume also fails to deliver

- **WHEN** the gate trips and the resumed turn ends without calling any deliverable tool
- **THEN** `executeTest` returns failure with an error explaining the run ended without delivering, and the failure is posted to the thread

#### Scenario: Session cannot be resumed

- **WHEN** the gate trips and the SDK wrapper falls back to a fresh session because the original session is missing
- **THEN** the harness abandons the corrective attempt and fails loudly with the same error path

#### Scenario: Only one corrective attempt

- **WHEN** a corrective resume has already been attempted for a run
- **THEN** no further resumes are attempted regardless of outcome

### Requirement: Tester runs keep their own record

Each tester run SHALL save its own record under its branch's session folder, holding its session id, its SDK session id, who asked, its focus, its status, its start and end times, its deliveries (clips and screenshot sets, each with its title and permalink) and its result, plus a log of its own. It SHALL NOT overwrite the saved state or log of the change on the same branch. A record SHALL be findable from a delivery's or its start message's permalink.

#### Scenario: Recording saved

- **WHEN** a recording ends in a code channel
- **THEN** a record of that run exists with its SDK session id, its deliveries and its result, and the change's saved state is unchanged

#### Scenario: Screenshot delivery saved

- **WHEN** a run delivers a flow through `upload_screenshots`
- **THEN** its record lists that delivery as screenshots, with its title and the permalink of each image

#### Scenario: Older record without a delivery kind

- **WHEN** a saved record lists clips that carry no delivery kind
- **THEN** the record still loads, and those entries read as video clips

#### Scenario: Thread tester run saved

- **WHEN** a tester run started from a thread ends
- **THEN** it has its own record and log, apart from any change on the same branch

#### Scenario: Found from a clip

- **WHEN** an operator fetches a session by a clip's permalink
- **THEN** the fetch returns that tester run's record, its log and its SDK transcript

#### Scenario: Found from a screenshot

- **WHEN** an operator fetches a session by the permalink of a delivered screenshot
- **THEN** the fetch returns that tester run's record, its log and its SDK transcript

#### Scenario: Found from the start message

- **WHEN** an operator fetches a session by a recording's start-message permalink, and the run delivered nothing
- **THEN** the fetch returns that tester run's record, its log and its SDK transcript

#### Scenario: Run cut off by a restart

- **WHEN** the process stops while a tester run is in progress
- **THEN** its record keeps the last status written before the stop, and the record is still readable
