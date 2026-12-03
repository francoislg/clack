# tester-mode Specification

## Purpose
Tester mode lets dev+ users ask Clack to test a PR or branch: a reduced-privilege worker acquires a worktree, boots and seeds the app, drives it through the Playwright MCP, and uploads a recording to the Slack thread. It covers the opt-in config, the `run_test` intent, the read-only toolbelt, teardown, timeouts, concurrency, and the deliverable gate.

## Requirements

### Requirement: Tester feature is opt-in and inert by default

The tester feature SHALL be disabled unless `config.tester.enabled` is `true`. When disabled or absent, the `run_test` action tool, the tester toolbelt, and any tester Home Tab surface SHALL NOT be registered, and no tester behavior SHALL be observable. The tester config block SHALL be validated with a zod schema like all other config.

#### Scenario: Feature absent

- **WHEN** `config.tester` is absent or `enabled` is `false`
- **THEN** the `run_test` tool is not registered, no tester intent can be staged, and Clack behaves exactly as it did before this change

#### Scenario: Feature enabled

- **WHEN** `config.tester.enabled` is `true`
- **THEN** the `run_test` action tool is registered for eligible users and tester runs can be requested

#### Scenario: Malformed config block

- **WHEN** `config.tester` is present but malformed (e.g. `enabled` is not a boolean)
- **THEN** boot fails fast with a formatted zod error, consistent with the other boot-config readers

### Requirement: Test requests are staged via a run_test action intent

When the feature is enabled, Claude SHALL detect a test request (e.g. "test this PR") and stage a test intent via a `run_test` action tool that mirrors `propose_change`. The tool SHALL be available only to dev+ users. The staged intent SHALL identify the target repository and the branch/PR to test.

#### Scenario: Dev user requests a test in a thread

- **WHEN** a dev+ user says "test this PR" in a thread and the feature is enabled
- **THEN** Claude stages a `run_test` intent resolving the target repo and branch, surfaced to the user as a test action

#### Scenario: Below-threshold user requests a test

- **WHEN** a user below the dev role requests a test
- **THEN** the `run_test` tool is not offered and no tester run is started

#### Scenario: Target cannot be resolved

- **WHEN** a test is requested but no PR/branch can be resolved from the thread context and the request references a PR or branch
- **THEN** no intent is staged and Claude asks the user to name the branch or PR explicitly

#### Scenario: User asks to record current behavior without a PR

- **WHEN** a dev+ user asks to test or record a feature as it works today (no PR referenced)
- **THEN** Claude stages a `run_test` intent with `new_branch: true` and a throwaway branch name, and the staged intent carries `resumeRemoteBranch: false`

#### Scenario: new_branch omitted keeps resume semantics

- **WHEN** a `run_test` intent is staged without `new_branch`
- **THEN** the staged intent carries `resumeRemoteBranch: true`, byte-for-byte identical to pre-change behavior

#### Scenario: Protected branch still rejected with new_branch

- **WHEN** `run_test` is called with a protected branch name (e.g. `main`), regardless of `new_branch`
- **THEN** the tool returns an error and no intent is staged

#### Scenario: Memory-recalled setup facts stay out of test_focus

- **GIVEN** query-mode Claude recalled a `tester-setup:<repo>` memory before staging a test
- **WHEN** it composes the `run_test` call
- **THEN** the `test_focus` describes the flows to exercise and any user-stated details, without repeating the recalled entry's boot/setup facts (ports, seed strategy, auth workarounds)

#### Scenario: User-stated setup instructions still flow through

- **GIVEN** the user says "test it against the staging config" in the thread
- **WHEN** Claude stages the test
- **THEN** that user-stated instruction is included in `test_focus`, provenance — not content type — being the exclusion criterion

### Requirement: run_test new_branch chooses a fresh or resumed branch

`run_test` SHALL accept an optional `new_branch: boolean` argument. When it is `true`, the staged intent SHALL carry `resumeRemoteBranch: false`, so the run creates a fresh throwaway branch off the repository's default branch instead of resuming an existing remote branch; when omitted or `false`, the intent SHALL carry `resumeRemoteBranch: true`. The protected-branch guard SHALL apply in both modes.

#### Scenario: Tool description steers new_branch use

- **WHEN** Claude reads the `run_test` tool description
- **THEN** it is instructed to use `new_branch: true` when the user asks to test or record current behavior (no PR in play)
- **AND** to name the branch a throwaway slug (e.g. `test/record-feature-x`)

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

### Requirement: Tester acquires a worktree on the target branch

A tester run SHALL acquire a worktree on the target branch, reusing worktree provisioning (branch checkout, unique ports, `.env`, install step). With `resumeRemoteBranch: true` (the default) it SHALL check the branch out from its own remote head via the cold-PR resume path, preserving the PR's commits; with `resumeRemoteBranch: false` (staged via `new_branch: true`) it SHALL create it from `origin/<default>` via the fresh-branch acquire path.

#### Scenario: Branch exists on the remote

- **WHEN** a tester run targets an existing PR branch (default mode)
- **THEN** the worktree is acquired from `origin/<branch>` with the PR's commits intact and the provisioned ports/`.env`

#### Scenario: Branch missing on the remote

- **WHEN** the target branch does not exist on the remote and the intent carries `resumeRemoteBranch: true`
- **THEN** the run fails with a clear error and no worktree or branch is modified
- **AND** no branch is clobbered

#### Scenario: Fresh branch off the default branch

- **WHEN** a tester run was staged with `new_branch: true`
- **THEN** the worktree is acquired on a fresh branch created from `origin/<default>` with the provisioned ports/`.env`, and no remote-branch existence check is performed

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

### Requirement: Tester seeds test data when configured

When a per-repo `tester_data_setup_instructions.md` exists, a tester run SHALL execute it after boot to seed test data, following the same instruction-file resolution as `worktree_setup_instructions.md`. When absent, the run SHALL proceed without a seeding step. When the repo declares a baseline, core's data step replaces this seeding, and the file SHALL NOT be added to the prompt.

#### Scenario: Repo provides data setup instructions

- **WHEN** the target repo has `tester_data_setup_instructions.md`
- **THEN** the tester runs those instructions after the app boots and before driving it

#### Scenario: Repo has no data setup instructions

- **WHEN** the target repo has no `tester_data_setup_instructions.md`
- **THEN** the tester skips seeding and proceeds to drive the app

#### Scenario: Data setup instructions fail

- **WHEN** `tester_data_setup_instructions.md` exists but its steps fail
- **THEN** the run aborts with a `report_status` narration of the failure and proceeds to teardown — it does not drive a partially-seeded app

#### Scenario: Repo with a baseline

- **WHEN** the target repo declares a baseline and also has `tester_data_setup_instructions.md`
- **THEN** the prompt omits that file, and Claude starts from the data core prepared

### Requirement: Tester guarantees app process teardown

A tester run boots a long-lived application process. On completion, failure, or cancellation, the run SHALL terminate that process by port/PID, independent of worktree removal, so no dev server or held port leaks after the run ends. A failed kill (e.g. the process already exited) SHALL be logged and SHALL NOT block the remainder of cleanup.

#### Scenario: Run completes normally

- **WHEN** a tester run finishes
- **THEN** the app process it started is killed and its port is released

#### Scenario: Run crashes mid-drive

- **WHEN** a tester run errors before reaching teardown
- **THEN** cleanup still kills the started app process and releases its port

#### Scenario: Run is cancelled

- **WHEN** a user cancels an in-flight tester run (e.g. via the stop reaction)
- **THEN** cleanup kills the started app process and releases its port

### Requirement: Tester runs are bounded by a timeout

A tester run SHALL enforce a configurable overall timeout (following the existing changes-workflow timeout pattern). When boot, seed, or drive exceeds it, the run SHALL abort, narrate which phase timed out via `report_status`, and still execute full teardown.

#### Scenario: Run exceeds the timeout

- **WHEN** a tester run exceeds the configured timeout
- **THEN** the run aborts with a status message naming the phase that timed out, and teardown still kills the app process and releases its port

### Requirement: Tester runs report progress and are cancellable

A tester run SHALL post progress to the originating thread via `report_status` (as worker runs do) and SHALL be cancellable through the existing stop-reaction mechanism.

#### Scenario: User follows and cancels a run

- **WHEN** a tester run is in progress
- **THEN** progress updates appear in the thread, and reacting with the stop emoji cancels the run

### Requirement: Tester concurrency is capped

Tester runs SHALL be capped at `tester.maxConcurrent` (default 1). Each run SHALL hold the lowest free slot in `1..maxConcurrent` until it ends. A repository with run services SHALL have at most one active run. A run that cannot start, because no slot is free or its repository's single run is active, SHALL wait in a FIFO tester queue with no depth limit, holding no worker, service or browser, and SHALL start when it can.

#### Scenario: Concurrent test requests exceed the cap

- **WHEN** a tester run is requested while `maxConcurrent` runs are active
- **THEN** the request joins the tester queue, its requester is told it is queued with its position, no service or workspace is touched, and running tests are unaffected

#### Scenario: Queued run starts when a slot frees

- **GIVEN** a tester run is queued
- **WHEN** an active tester run ends, whatever its outcome
- **THEN** the first queued run that can use the freed slot takes it and starts, and only then takes or borrows its worker

#### Scenario: Exclusive repository does not block other repositories

- **GIVEN** a repository with run services has an active tester run, the head of the queue is another run for that repository, and a later queued run targets a different repository
- **WHEN** a slot frees
- **THEN** the run for the different repository starts, and the head of the queue keeps its place until its repository's run ends

#### Scenario: Backstop starts a missed hand-off

- **GIVEN** a tester run is queued and a slot it can use is free
- **WHEN** the change-monitor tick runs
- **THEN** the queued run takes the slot and starts

#### Scenario: Slot numbers are reused

- **WHEN** `maxConcurrent` is 2, runs hold slots 1 and 2, and the run on slot 1 ends
- **THEN** the next accepted run holds slot 1

#### Scenario: Slot released on every exit path

- **WHEN** a tester run completes, fails, times out, or is cancelled
- **THEN** its slot is free for the next run, and the tester queue is drained

### Requirement: Tester prompt forbids ending the turn to wait

The tester system prompt SHALL state, as a hard rule, that the run terminates the instant Claude ends its turn (stops calling tools), that background task notifications are delivered only while the turn is open, and that Claude MUST NEVER end its turn to wait for a background task, monitor notification, build, or bundle — long-running conditions MUST be awaited by polling with Bash within the open turn.

#### Scenario: Hard rule present in the assembled prompt

- **WHEN** the tester system prompt is assembled for any run
- **THEN** it contains the turn-end hard rule — stating both that the run terminates when Claude stops calling tools and that Claude must never end the turn to wait — independent of repo-specific instruction overrides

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

### Requirement: A gated tester run never ends silently

If the corrective resume cannot restore the original session, or the resumed turn ALSO ends without a deliverable tool call, the run SHALL fail with an error message that reaches the Slack thread and explains that the run ended without delivering a recording or status report. A gated tester run MUST never end silently.

#### Scenario: Resume fallback is detected from the wrapper's signal

- **WHEN** the resume falls back to a fresh session
- **THEN** the harness detects it from the SDK wrapper's explicit fallback signal, not by session-id comparison, which is unreliable because a successful resume may mint a new id
- **AND** the harness aborts the fresh-session run rather than let the context-free corrective prompt execute
- **AND** the run fails with the error message posted to the thread

### Requirement: run_test isolated override

`run_test` SHALL accept an optional `isolated` boolean, which Claude sets when the requester asks for an isolated test (e.g. "test this PR isolated"). The staged intent SHALL carry it to the run, where it forces the `isolated` data mode. When it is omitted, the staged intent SHALL be unchanged.

#### Scenario: Requester asks for isolation

- **WHEN** a dev+ user says "test this PR isolated"
- **THEN** Claude stages `run_test` with `isolated: true`, and the run's data mode is `isolated`

#### Scenario: Flag omitted

- **WHEN** `run_test` is staged without `isolated`
- **THEN** the staged intent has no isolation flag, and the mode is resolved from the baseline rules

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
