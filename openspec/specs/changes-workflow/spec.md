# changes-workflow Specification

## Purpose
The Changes Workflow lets dev+ users request code changes from Slack: Claude implements them in a git worktree acquired from the worker pool, pushes a branch, and opens or continues a pull request. It covers configuration and availability per trigger and context, change detection and state, thread follow-up commands (review, update, merge, close, recovery), PR operations, worker visibility and queueing, and localized status messages.
## Requirements
### Requirement: Changes Workflow Configuration

The system SHALL support a top-level configuration section for the change request workflow.

#### Scenario: Top-level workflow configuration
- **WHEN** `changesWorkflow` is configured at the root config level
- **THEN** it defines the global workflow behavior
- **AND** includes: `enabled`, `timeoutMinutes`, `additionalAllowedTools`, `sessionExpiryHours`, `monitoringIntervalMinutes`

#### Scenario: Disable workflow globally (default)
- **WHEN** `changesWorkflow` is not configured or `enabled` is `false`
- **THEN** all messages are treated as Q&A queries regardless of trigger settings
- **AND** no change execution occurs

#### Scenario: Per-trigger opt-in for direct messages
- **GIVEN** `changesWorkflow.enabled` is `true` at root level
- **WHEN** `directMessages.changesWorkflow.enabled` is `true`
- **THEN** the system enables change detection for DMs from dev users
- **AND** Claude uses semantic analysis to identify change requests vs questions

#### Scenario: Per-trigger opt-in for mentions
- **GIVEN** `changesWorkflow.enabled` is `true` at root level
- **WHEN** `mentions.changesWorkflow.enabled` is `true`
- **THEN** the system enables change detection for mentions from dev users
- **AND** Claude uses semantic analysis to identify change requests vs questions

#### Scenario: Per-trigger opt-in for reactions with custom trigger
- **GIVEN** `changesWorkflow.enabled` is `true` at root level
- **WHEN** `reactions.changesWorkflow.enabled` is `true`
- **THEN** the system listens for the `reactions.changesWorkflow.trigger` emoji
- **AND** processes the reacted message as a change request
- **AND** uses a different emoji than the Q&A trigger

#### Scenario: Reactions change trigger configuration
- **WHEN** `reactions.changesWorkflow.trigger` is configured
- **THEN** that emoji triggers change requests (e.g., "clack-work")
- **AND** the regular `reactions.trigger` emoji triggers Q&A queries

#### Scenario: Trigger disabled but workflow enabled
- **GIVEN** `changesWorkflow.enabled` is `true` at root level
- **AND** `directMessages.changesWorkflow.enabled` is `false` or not set
- **WHEN** a user sends a DM
- **THEN** all messages are treated as Q&A queries for that trigger type

#### Scenario: Execution timeout configuration
- **WHEN** `changesWorkflow.timeoutMinutes` is configured
- **THEN** the system uses that value as the maximum execution time
- **AND** defaults to 10 minutes if not specified

#### Scenario: Additional allowed tools
- **WHEN** `changesWorkflow.additionalAllowedTools` is configured as an array
- **THEN** those tools are added to the default allowed tools for change execution
- **AND** allows enabling tools like `WebFetch`, `WebSearch` for changes

#### Scenario: Session expiry configuration
- **WHEN** `changesWorkflow.sessionExpiryHours` is configured
- **THEN** idle sessions are cleaned up after that period
- **AND** defaults to 24 hours if not specified

#### Scenario: Monitoring interval configuration
- **WHEN** `changesWorkflow.monitoringIntervalMinutes` is configured
- **THEN** the completion monitor runs at that interval
- **AND** defaults to 15 minutes if not specified
- **AND** set to 0 to disable monitoring

#### Scenario: Reusable folders configuration block
- **WHEN** `changesWorkflow.reusableFolders` is configured
- **THEN** it accepts: `enabled` (bool), `minimumProvisioned` (int), `maxConcurrent` (int), `maxQueueDepth` (int), `idleReleaseHours` (int), `dirtyTrackedQuarantine` (bool)
- **AND** when `enabled` is `false` or absent, the disposable per-branch worktree model is used

### Requirement: Continue an Existing Pull Request

The Changes Workflow SHALL support continuing an existing pull request — advancing the work on its branch (e.g. addressing review comments, pushing follow-up commits) rather than only creating a fresh change. When no session exists, continuation SHALL acquire the worker via the resume-from-remote-branch mode so a cold PR's commits are preserved. Continuation SHALL NOT merge the PR.

#### Scenario: Continue a warm PR branch

- **GIVEN** a PR whose worktree is still on a worker (`findByBranch` returns it) and whose session belongs to the requesting conversation
- **WHEN** continuation is requested for that PR
- **THEN** the workflow resumes in that worktree and pushes follow-up commits to the same branch

#### Scenario: Continue a cold PR branch

- **GIVEN** a PR whose worktree was reclaimed (no warm worker has the branch) and no change session exists for it
- **WHEN** continuation is requested for that PR
- **THEN** the worker is acquired in resume-from-remote-branch mode (checked out from the PR's remote head)
- **AND** the PR's existing commits are preserved
- **AND** continuation reuses the existing worker-mode execution, push, and PR-update path
- **AND** follow-up commits are pushed to the same branch

#### Scenario: Continue a PR owned by another conversation

- **GIVEN** a PR whose change session is alive under another conversation's sessionId and not live
- **WHEN** continuation is requested for that PR from the current conversation
- **THEN** the session is adopted per the Change Session Adoption requirement (re-homing the session) and the continuation executes as a follow-up on it
- **AND** no parallel session is created

#### Scenario: Continuation never merges

- **WHEN** a continuation completes successfully
- **THEN** the PR is updated but not merged

#### Scenario: Continuation requests resume mode explicitly

- **GIVEN** the continue kind targets an existing PR
- **WHEN** it triggers the workflow
- **THEN** it explicitly requests the resume-from-remote-branch acquire mode (so a fresh-branch acquire cannot silently clobber the PR)

#### Scenario: Dirty branch on continuation routes through quarantine

- **GIVEN** the PR's worker has uncommitted modified-tracked files (e.g. from a prior failed run)
- **WHEN** continuation attempts to acquire/switch the branch
- **THEN** the existing dirty-tracked quarantine path applies (per `dirtyTrackedQuarantine`) rather than discarding the changes
- **AND** the unit records the quarantine as its blocker

#### Scenario: Detached follow-up re-acquire preserves PR commits

- **GIVEN** a change session with a PR (`prUrl` set or status `pr_created`) whose worktree binding was detached (e.g. by the idle sweep)
- **WHEN** a follow-up command re-acquires a worker
- **THEN** the acquire uses resume-from-remote-branch mode so the branch is checked out from its own remote head, not rebuilt from the default branch
- **AND** a remotely-deleted branch surfaces as a follow-up error rather than silently rebasing from the default branch

### Requirement: Continuation Addresses Review Comments and Resolves Threads

When continuing a pull request, the workflow SHALL be able to incorporate the PR's outstanding review comments (from human reviewers and the Claude Code GitHub bot) into the worker-mode task, push the resulting changes, and resolve the addressed review threads.

#### Scenario: Comments incorporated and threads resolved on continuation

- **GIVEN** a PR with outstanding review comments
- **WHEN** continuation runs with those comments as context
- **THEN** the worker addresses them and pushes
- **AND** the addressed review threads are resolved

### Requirement: Autonomous Button-less Execution from a Scheduled Context

The Changes Workflow SHALL execute a staged change or continuation triggered from a scheduled (cron) context via `submit_response` with `auto: true`, without a Slack button click, when the actor's role passes the change-tool gate and `changesWorkflow.enabled` is set. Execution SHALL be awaited so the firing job remains in-flight until the workflow completes, bounding concurrency to one change at a time per cron job.

#### Scenario: Auto-executed change from a cron fire

- **GIVEN** a scheduled fire whose actor passes the change-tool gate and `changesWorkflow.enabled` is true
- **WHEN** Claude calls `propose_change` then `submit_response` with `{ type: "change", ref, auto: true }`
- **THEN** the workflow executes immediately without a button click
- **AND** the firing job stays in-flight until the workflow completes

#### Scenario: Concurrent fire is skipped while a change runs

- **GIVEN** a scheduled change is still executing from a prior fire
- **WHEN** the next scheduled tick occurs for the same job
- **THEN** that tick is skipped by the scheduler's running-job guard, so no second concurrent change starts
- **AND** the running-job guard is keyed on the `CronJob` id

### Requirement: Change Request Detection

The system SHALL detect change request intent via the `propose_change` MCP tool call. The tool SHALL enforce the `clack/{type}/{name}` naming convention when creating a NEW branch and SHALL skip that check when continuing an EXISTING branch (`continue_existing_pr: true`). Regardless of continuation, the tool SHALL refuse a change targeting a protected branch (the repository's default branch, `main`, or `master`).

#### Scenario: Claude-driven detection via tool
- **GIVEN** `changesWorkflow.enabled` is `true` AND the trigger's changes workflow is enabled
- **AND** the user has dev role (or higher)
- **WHEN** Claude determines the message is requesting code changes
- **THEN** Claude calls `propose_change` with branch, description, and repo
- **AND** the tool validates the input and returns a ref ID
- **AND** Claude includes a `change` action in `submit_response` referencing the ref

#### Scenario: Claude identifies question (no tool call)
- **GIVEN** change tools are available
- **WHEN** Claude determines the message is asking a question
- **THEN** Claude does NOT call `propose_change`
- **AND** Claude calls `submit_response` with an answer and standard Q&A actions

#### Scenario: Branch validation for a new branch
- **WHEN** Claude calls `propose_change` with a branch name and `continue_existing_pr` is absent or false
- **THEN** the tool validates the branch follows `clack/{type}/{name}` convention
- **AND** validates `type` is one of: fix, feat, refactor, docs, chore
- **AND** returns an error if validation fails, allowing Claude to retry

#### Scenario: Convention skipped when continuing an existing branch
- **WHEN** Claude calls `propose_change` with `continue_existing_pr: true`
- **THEN** the tool accepts the branch name without applying the `clack/{type}/{name}` convention check, because the branch already exists and its name is a given
- **AND** a branch name that does not match the convention (e.g. `feature/foo`) is accepted

#### Scenario: Relaxed name cannot create a junk branch
- **GIVEN** `propose_change` accepted a non-convention branch name under `continue_existing_pr: true`
- **WHEN** the worker is acquired in resume-from-remote-branch mode and the branch does not exist on the remote
- **THEN** acquisition fails with `RemoteBranchNotFound` rather than creating a new branch under that name

#### Scenario: Worktree-creation backstop honors continuation
- **WHEN** the disposable-model `createWorktree` backstop is invoked with `resumeRemoteBranch` true (acquiring in resume-from-remote-branch mode)
- **THEN** it mirrors the `propose_change` carve-out and does NOT reject the branch on the `clack/{type}/{name}` convention
- **AND** when `resumeRemoteBranch` is false it still refuses to create a worktree on a branch that does not follow the convention

#### Scenario: Protected branch refused even on continuation
- **WHEN** `propose_change` is called with `continue_existing_pr: true` and a protected branch name (the repo default, `main`, or `master`)
- **THEN** the tool returns an error and does not stage the change
- **AND** `createWorktree` likewise refuses to provision a worktree on a protected branch regardless of `resumeRemoteBranch`

#### Scenario: Repository validation in tool
- **WHEN** Claude calls `propose_change` with a repo name
- **THEN** the tool validates the repo exists in configuration and supports changes
- **AND** returns an error with the list of available repos if validation fails

#### Scenario: Existing worktree detection
- **GIVEN** the pool's `findByBranch` and/or the branch→session lookup report existing work for the specified branch
- **WHEN** Claude calls `propose_change`
- **THEN** the tool returns success with the ref ID plus existing-work metadata (status, last activity)
- **AND** the metadata includes a `continuation` state: `resume-here` (session belongs to this conversation), `adopt` (session alive in another conversation and adoptable — named owner, will be moved here on start), `live` (a run is executing in another conversation — steer the user there), or `fresh` (no session; normal cold continuation)
- **AND** the tool's Claude-facing text explains the consequence of each state
- **AND** detection uses the pool's mode-agnostic branch lookup (`findByBranch`) plus the branch→session lookup, not a disposable-mode path probe
- **AND** the report states what continuation will do, so Claude can narrate it before any button is clicked
- **AND** propose-time reporting is advisory only; enforcement stays at execution time

#### Scenario: Reusable-mode branch is detected at propose time
- **GIVEN** the reusable pool is enabled and a `worker-N` folder currently holds the specified branch
- **WHEN** Claude calls `propose_change`
- **THEN** the existing-work metadata is populated (a worktree-path probe finds nothing in this mode)

#### Scenario: Explicit change request via work-mode reaction
- **GIVEN** `changesWorkflow.enabled` is `true` AND `reactions.changesWorkflow.enabled` is `true`
- **WHEN** a dev+ user reacts with the work-mode emoji
- **THEN** the system processes the message through the standard `processMessage` pipeline with `workMode: true`
- **AND** Claude receives a prompt hint to use `propose_change` with `auto: true`
- **AND** the change is auto-executed without a button click

#### Scenario: Work-mode reaction from non-dev user
- **GIVEN** `reactions.changesWorkflow.enabled` is `true`
- **WHEN** a non-dev user reacts with the work-mode emoji
- **THEN** the system processes the message through the standard Q&A flow
- **AND** no change proposal tools are available (per existing role gating)

### Requirement: Change Request State Management

The system SHALL track active change execution as runtime state on the unified thread session.

#### Scenario: Track active changes via unified session

- **WHEN** a change request starts execution
- **THEN** the system populates `activeChange` on the existing thread session with: branch, repo, description, worktree, status, start time
- **AND** the session's in-memory thread index already maps the thread to this session

#### Scenario: Prevent duplicate requests only during active execution

- **GIVEN** a user has a session with `activeChange` in an actively-executing state (`executing`, `reviewing`, `merging`)
- **WHEN** they send another change request (outside the existing thread)
- **THEN** the system responds that they have a pending request
- **AND** provides a link to the existing thread

#### Scenario: Allow new changes when existing session is idle

- **GIVEN** a user has a session with `activeChange` in `pr_created` state
- **WHEN** they send a new change request in a different thread
- **THEN** the system allows the new change to proceed
- **AND** the existing session's `activeChange` remains available for context

### Requirement: Change Request Feedback

The system SHALL provide feedback throughout the change request lifecycle.

#### Scenario: Acknowledge change request
- **WHEN** a change action is approved by the user (button click) or auto-executed
- **THEN** the system immediately replies with a status message
- **AND** resolves the staged intent to get branch, description, and repo
- **AND** starts the change workflow

#### Scenario: Initial progress message
- **WHEN** the change workflow starts (before Claude begins executing)
- **THEN** the orchestrator posts one initial status message to the thread (e.g., "Setting up workspace...")
- **AND** after Claude starts, Claude owns all further communication via the `report_status` tool

#### Scenario: Success determined from session state
- **GIVEN** Claude has finished executing
- **WHEN** the orchestrator reads the session state
- **AND** the session has a `prUrl` and status `pr_created`
- **THEN** the workflow returns success with the PR URL

#### Scenario: Failure determined from session state
- **GIVEN** Claude has finished executing
- **WHEN** the orchestrator reads the session state
- **AND** the session does NOT have a `prUrl`
- **THEN** the workflow returns failure
- **AND** the worktree is preserved for recovery

### Requirement: Thread Follow-up Commands

The system SHALL support follow-up actions in threads via Claude's intent analysis, not via state-gated tool availability. Claude receives active change context (if any) as prompt context and decides what to do based on the user's message.

#### Scenario: Follow-up on active change via context

- **GIVEN** a thread's session has `activeChange` with a branch and optional PR URL
- **WHEN** a user replies in that thread
- **THEN** Claude receives the active change details as prompt context (branch, repo, status, PR URL)
- **AND** Claude determines the user's intent from the message content
- **AND** Claude uses the appropriate tools (Clack tools, GitHub MCP, or both) to fulfill the request

#### Scenario: Follow-up after change execution cleared

- **GIVEN** a thread previously had an active change that has since been cleared (PR merged/closed)
- **WHEN** a user replies in that thread
- **THEN** Claude reads the thread context from Slack which contains the PR URL and outcome
- **AND** Claude can answer questions about the change, propose a new one, or act on the PR via GitHub MCP

#### Scenario: Action on unrelated PR in active change thread

- **GIVEN** a thread has an active change on branch X with PR #123
- **WHEN** the user asks Claude to act on a different PR (e.g., "comment on PR #456 on repo Y")
- **THEN** Claude identifies the target as PR #456 on repo Y, not the active change's PR
- **AND** Claude uses GitHub MCP tools to fulfill the request
- **AND** the active change context is unaffected

#### Scenario: Review command execution

- **GIVEN** an update that involves reviewing PR feedback is requested
- **WHEN** the orchestrator starts the review flow
- **THEN** it fetches PR comments and reviews via the GitHub API
- **AND** builds a review prompt with the fetched feedback
- **AND** runs Claude with `review` mode tools (`git_push`, `report_status`)
- **AND** Claude implements review feedback, commits, and pushes via `git_push` tool
- **AND** Claude reports results via `report_status` tool

#### Scenario: Merge command execution

- **GIVEN** a merge action is approved
- **WHEN** the orchestrator starts the merge flow
- **THEN** it runs Claude with `merge` mode tools (`merge_pr`, `report_status`)
- **AND** Claude calls `merge_pr` which handles the merge, branch cleanup, and clearing `activeChange` from the session
- **AND** Claude reports the result via `report_status`

#### Scenario: Update command execution

- **GIVEN** an update action is approved
- **WHEN** the orchestrator starts the update flow
- **THEN** it runs Claude with `update` mode tools (`git_push`, `report_status`) plus standard code tools
- **AND** Claude implements the requested changes, commits, and pushes via `git_push`
- **AND** Claude reports results via `report_status`

#### Scenario: Close command execution

- **GIVEN** a close action is approved
- **WHEN** the orchestrator starts the close flow
- **THEN** it runs Claude with `close` mode tools (`close_pr`, `report_status`)
- **AND** Claude calls `close_pr` which handles closing, optional branch deletion, and clearing `activeChange` from the session
- **AND** Claude reports the result via `report_status`

#### Scenario: Follow-up as question

- **GIVEN** a thread with or without active change execution
- **WHEN** Claude determines the message is a question (not an action request)
- **THEN** Claude responds with a standard Q&A answer via `submit_response`

### Requirement: PR Operations via GitHub API

The system SHALL perform all PR operations through the GitHub API using Octokit.

#### Scenario: Ensure PR via API (idempotent create)
- **GIVEN** changes have been committed and pushed to a branch
- **WHEN** a PR needs to be created
- **THEN** the system first checks for an existing open PR on the branch using `GET /repos/{owner}/{repo}/pulls?head={owner}:{branch}&state=open`
- **AND** if an open PR exists, returns the existing PR URL without creating a duplicate
- **AND** if no open PR exists, creates a new PR using `POST /repos/{owner}/{repo}/pulls`
- **AND** sets the title, body, base branch, and head branch
- **AND** returns the PR URL on success

#### Scenario: Merge PR via API
- **GIVEN** a PR is open and ready to merge
- **WHEN** a merge is requested
- **THEN** the system uses Octokit to merge the PR (`PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge`)
- **AND** uses the configured merge strategy (squash, merge, or rebase)

#### Scenario: Close PR via API
- **GIVEN** a PR is open
- **WHEN** a close is requested
- **THEN** the system uses Octokit to close the PR (`PATCH /repos/{owner}/{repo}/pulls/{pull_number}`)
- **AND** sets the state to `closed`

#### Scenario: Get PR status via API
- **GIVEN** a PR URL exists in the session
- **WHEN** the system checks PR status
- **THEN** it uses Octokit to fetch the PR state (`GET /repos/{owner}/{repo}/pulls/{pull_number}`)
- **AND** returns `OPEN`, `MERGED`, or `CLOSED`

#### Scenario: Fetch PR review comments via API
- **GIVEN** a review command is triggered
- **WHEN** the system fetches PR feedback
- **THEN** it uses Octokit to get comments and reviews
- **AND** passes the feedback to Claude for implementation

#### Scenario: Delete remote branch via API
- **GIVEN** a PR has been merged or closed
- **WHEN** branch deletion is requested
- **THEN** the system uses Octokit to delete the branch (`DELETE /repos/{owner}/{repo}/git/refs/heads/{branch}`)

#### Scenario: Push via git with token authentication
- **GIVEN** changes need to be pushed to a remote branch
- **WHEN** a push operation is needed
- **THEN** the system configures the remote URL with a fresh installation token
- **AND** uses `simple-git` to push over HTTPS

### Requirement: Worker Visibility

The system SHALL provide real-time visibility into change execution progress, including pool state when reusable folders are enabled.

#### Scenario: Session state persistence
- **WHEN** a change session is created
- **THEN** the system creates `data/worktree-sessions/{branch-name}/state.json`
- **AND** the state includes: sessionId, status, phase, branch, repo, userId, description, prUrl, startedAt, lastActivityAt, lastMessage, channel, threadTs, cancelledBy

#### Scenario: State updates during execution
- **WHEN** the session status changes (planning → executing → pr_created → etc., or cancelled from any active state)
- **THEN** the system updates `state.json` with new status and phase
- **AND** updates `lastActivityAt` timestamp

#### Scenario: Execution logging
- **WHEN** Claude produces output during change execution
- **THEN** the system appends to `data/worktree-sessions/{branch-name}/execution.log`
- **AND** each log entry includes a timestamp in ISO format

#### Scenario: Session folder cleanup on success
- **GIVEN** a change session completes successfully (merged or closed)
- **WHEN** the session is removed
- **THEN** the session folder is deleted from `data/worktree-sessions/`

#### Scenario: Session folder preserved on failure or cancellation
- **GIVEN** a change session fails or is cancelled
- **WHEN** cleanup runs
- **THEN** the session folder is NOT deleted
- **AND** the folder is preserved indefinitely for debugging
- **AND** manual deletion is required to remove it

#### Scenario: Active workers display
- **GIVEN** a user with dev role views the Home tab
- **WHEN** there are active change sessions
- **THEN** the Home tab Workers section groups them into one collapsible container per repo
- **AND** each worker line shows: status, description, branch, repo, user, and PR link (if available)
- **AND** cancelled workers display with a distinct emoji and "Cancelled" label

#### Scenario: Cancellation metadata persisted
- **WHEN** a worker execution is cancelled
- **THEN** `state.json` includes `cancelledBy: { userId, reason? }`
- **AND** `execution.log` records "Cancelled by <userId>: <reason>"
- **AND** status is set to `"cancelled"` (distinct from `"failed"`)

#### Scenario: Pool state visible when reusable folders enabled
- **GIVEN** `reusableFolders.enabled` is `true` and the viewer is dev or higher
- **WHEN** the Home Tab renders
- **THEN** the Workers section shows one container per repo whose subtitle lists the repo's non-zero slot counts (idle, busy, initializing, quarantined, failed) and queue depth
- **AND** the disposable-mode active-change lines are not shown when the pool is enabled

### Requirement: Cancelled Change Status

The system SHALL support `"cancelled"` as a terminal `ChangeStatus` distinct from `"failed"`.

#### Scenario: Cancelled is terminal for blocking purposes
- **WHEN** a change has status `"cancelled"`
- **THEN** it does not block new change requests from the same user
- **AND** it is skipped during session restoration on startup
- **AND** the worktree and session folder are preserved (not cleaned up) so the user can resume by requesting the same change again

#### Scenario: Phase mapping
- **WHEN** `statusToPhase` is called with `"cancelled"`
- **THEN** it returns `"Cancelled"`

#### Scenario: Workflow sets cancelled status
- **WHEN** a worker execution returns after being aborted
- **AND** `activeChange.cancelledBy` is set
- **THEN** `workflow.ts` sets the status to `"cancelled"` (not `"failed"`)
- **AND** returns `ChangeResult` with `cancelled: true` and `cancelledBy` info

#### Scenario: ChangeResult carries cancellation info
- **WHEN** a cancelled `ChangeResult` is returned
- **THEN** it includes `cancelled: true` and `cancelledBy: { userId, reason? }`
- **AND** the calling handler uses this to format the Slack message

#### Scenario: Cancellation during follow-up sets cancelled status
- **GIVEN** a change has status `pr_created` and a follow-up command (review, update, merge) is executing
- **WHEN** the follow-up execution is cancelled
- **THEN** the change status is set to `"cancelled"` regardless of prior status
- **AND** the PR remains on GitHub in its current state
- **AND** the user can request a new follow-up action in the same thread later

### Requirement: Worker Pool Mediation

The system SHALL route worktree acquisition and release through `WorkerPool` when `changesWorkflow.reusableFolders.enabled` is `true`.

#### Scenario: Acquire via pool on change start
- **GIVEN** `reusableFolders.enabled` is `true`
- **WHEN** `startChangeWorkflow` reaches the worktree-acquisition step
- **THEN** it calls `pool.acquire(repo, branch, sessionId)` instead of `createWorktree`
- **AND** the returned `Worker.worktreePath` is recorded on `activeChange.worktree`

#### Scenario: Release via pool on PR completion
- **GIVEN** `reusableFolders.enabled` is `true`
- **WHEN** the completion monitor detects a PR was merged or closed externally
- **THEN** it calls `pool.release(worker, "pr_merged" | "pr_closed")` instead of `removeWorktree`

#### Scenario: Release via pool on follow-up merge or close
- **GIVEN** `reusableFolders.enabled` is `true`
- **WHEN** the merge or close follow-up command completes successfully
- **THEN** the workflow calls `pool.release(worker, "pr_merged" | "pr_closed")` for the active worker

#### Scenario: Release via pool on discard
- **GIVEN** `reusableFolders.enabled` is `true`
- **WHEN** the `discard` recovery command runs on a failed change
- **THEN** the workflow calls `pool.release(worker, "discarded")` for the active worker
- **AND** the standard release dirty-check applies (clean → `idle`, dirty-tracked → quarantine)

#### Scenario: Disposable mode behaves as before
- **GIVEN** `reusableFolders.enabled` is `false` or unset
- **WHEN** the workflow runs any change
- **THEN** behavior matches the pre-change disposable model exactly
- **AND** no pool state is read or written

### Requirement: Detached Session Re-Acquire

The system SHALL support follow-up commands on sessions whose worker was detached during idle release.

#### Scenario: Re-acquire on follow-up
- **GIVEN** a session's `activeChange.worktree` is marked detached (post idle-release)
- **WHEN** any follow-up command (`review`, `update`, `merge`, `close`) executes
- **THEN** the workflow calls `pool.acquire(repo, branch, sessionId)`
- **AND** the returned worker is used for the command

#### Scenario: Re-acquire when pool is saturated
- **GIVEN** a detached session triggers a follow-up
- **AND** the pool is at `maxConcurrent` with no idle workers
- **WHEN** acquire is called
- **THEN** the request enqueues per the pool's queue rules
- **AND** the user is notified that the action is queued

### Requirement: Queue Acknowledgment

The system SHALL inform the user when a change request is enqueued.

#### Scenario: Initial Slack ack on queue
- **WHEN** a change request is enqueued by the pool
- **THEN** the orchestrator posts a status message indicating the request is queued and its position
- **AND** a follow-up status is posted when the request is dequeued and execution begins

#### Scenario: Pool-exhausted message
- **WHEN** the pool rejects with `PoolExhausted`
- **THEN** the orchestrator returns `{ success: false, error: <message indicating capacity is full> }`
- **AND** the Slack response surfaces the error to the user

### Requirement: Localized Bot-Authored Change Workflow Messages

All user-visible messages posted to Slack by change-workflow code itself (not by Claude through `report_status` or `submit_response`) SHALL be sourced from the localization dictionary via the `t()` helper. Dynamic values (branch name, repo name, PR URL, user mention, ISO timestamps, the description the user originally provided) SHALL pass through verbatim.

#### Scenario: Initial workspace setup message localized

- **GIVEN** the configured language is `"fr"`
- **WHEN** a change workflow starts and the orchestrator posts the initial "Setting up workspace…" status message before Claude begins executing
- **THEN** the message text is in French via `t()`

#### Scenario: Cancellation confirmation localized

- **GIVEN** the configured language is `"fr"`
- **WHEN** a worker is cancelled and the cancellation confirmation (e.g. "Cancelled by user") is posted
- **THEN** the bot-authored framing (e.g. "Cancelled by") is in French via `t()`
- **AND** the canceller's user mention `<@U…>` passes through verbatim

#### Scenario: External-merge / external-close notifications localized

- **GIVEN** the configured language is `"fr"`
- **WHEN** the background monitor detects an externally merged or closed PR and posts a notification to the original thread
- **THEN** the bot-authored notification text is in French via `t()`
- **AND** the PR URL and branch name pass through verbatim

#### Scenario: Quarantine DM localized

- **GIVEN** the configured language is `"fr"` AND the reusable-worker pool is enabled
- **WHEN** a worker is quarantined and the owner receives a DM
- **THEN** the bot-authored framing of the DM is in French via `t()`
- **AND** the quarantined file list passes through verbatim

#### Scenario: Active Workers Home Tab labels localized

- **GIVEN** the configured language is `"fr"`
- **WHEN** the Home Tab renders the Active Workers section
- **THEN** the section header, status labels, "Cancelled" indicator, and paused/one-time indicators are in French via `t()`
- **AND** the branch, repo, user mention, description, and PR URL pass through verbatim

#### Scenario: Idle-release and setup-version-mismatch admin notifications localized

- **GIVEN** the configured language is `"fr"`
- **WHEN** an idle-release or setup-version-mismatch admin notification is posted
- **THEN** its bot-authored text is in French via `t()`
- **AND** any ISO timestamps pass through verbatim

### Requirement: Claude-Authored Change Workflow Narration Honors Language Directive

Text produced by Claude within the change workflow — including `report_status` messages, PR-description content (within Clack's control rather than the user's literal template), commit messages, and any `submit_response` text — SHALL be produced in the configured language because the system prompt path used by change-workflow Claude invocations contains the language directive.

#### Scenario: report_status messages produced in configured language

- **GIVEN** the configured language is `"fr"`
- **WHEN** Claude calls `report_status` during change execution
- **THEN** the message text Claude provides is written in French (via the language directive)
- **AND** the bot posts the message verbatim, without further translation

#### Scenario: PR description content produced in configured language where Claude is the author

- **GIVEN** the configured language is `"fr"`
- **WHEN** Claude composes PR description content for `ensure_pr`
- **THEN** the prose Claude writes is in French (via the language directive)
- **AND** code blocks, file paths, identifiers, and quoted technical terms pass through in their original form

#### Scenario: Operator-supplied PR template passes through unchanged

- **GIVEN** the configured language is `"fr"` AND `{repo}/changes_instructions.md` contains an English PR template
- **WHEN** the template is loaded and presented to Claude
- **THEN** the template is NOT translated by the system
- **AND** the operator is responsible for translating the template if they want a fully French output
- **AND** the same holds for every operator-authored PR template loaded from `data/default_configuration/{repo}/changes_instructions.md` or repo overrides

### Requirement: Changes Workflow availability by context visibility

Beyond the per-trigger opt-in for mentions/DMs/reactions, the system SHALL make the Changes Workflow available on the `threadReply`, `autoRespond`, and `scheduled` triggers when global `changesWorkflow.enabled` is `true` AND the context is **visible** AND the acting user has change permission (`canRequestChanges(role)` — dev or higher).

#### Scenario: Dev replies in a visible thread
- **GIVEN** `changesWorkflow.enabled` is `true` and the context is visible (a real Slack channel)
- **AND** a user with role dev (or higher) replies in an existing thread without @mentioning the bot
- **WHEN** the reply is processed as a `threadReply` trigger
- **THEN** the Changes Workflow tools (`propose_change`, `request_update`, `cancel_worker_run`) are available
- **AND** an unambiguous "do it" directive stages the change with `auto: true` so it executes without a second click

#### Scenario: Non-dev starts the thread, a dev replies "do it"
- **GIVEN** `changesWorkflow.enabled` is `true` and the context is visible
- **AND** a thread was started by a non-dev user
- **WHEN** a dev (or higher) replies in that thread with a clear directive
- **THEN** availability is based on the replying dev's role, not the thread starter's, and the change can be staged and launched
- **AND** it is likewise independent of the thread's original trigger type, depending only on the replying user's role and the visibility/global rules

#### Scenario: No per-trigger config block for threadReply, autoRespond, or scheduled
- **GIVEN** `changesWorkflow.enabled` is `true` and the context is visible
- **WHEN** a turn is processed as `threadReply`, `autoRespond`, or `scheduled`
- **THEN** no per-trigger `changesWorkflow.enabled` config block is consulted, since these triggers have none

#### Scenario: Auto-respond and channel-bound scheduled are visible
- **GIVEN** `changesWorkflow.enabled` is `true`
- **WHEN** a turn is processed as `autoRespond`, or as `scheduled` bound to a real Slack channel
- **THEN** the Changes Workflow is available to a dev+ acting user (these are visible contexts)

#### Scenario: Channelless cron dispatch is an invisible context
- **GIVEN** a `scheduled` trigger dispatched to a channelless sentinel (`channelless:<jobId>`)
- **WHEN** the turn runs
- **THEN** the Changes Workflow tools are NOT available
- **AND** `auto`-execution of any staged change / config / update / skill intent is suppressed
- **AND** `post_to` auto-delivery still functions

#### Scenario: Member acting in a visible context
- **GIVEN** `changesWorkflow.enabled` is `true` and the context is visible
- **WHEN** a user with role member asks for a code change
- **THEN** the Changes Workflow tools are NOT available
- **AND** the bot explains that a dev is needed rather than reporting a tooling outage

#### Scenario: Workflow disabled globally
- **GIVEN** `changesWorkflow.enabled` is `false` or not configured
- **WHEN** any user acts in any context
- **THEN** the Changes Workflow is unavailable and the turn is treated as a Q&A query

### Requirement: Invisible Contexts Disable the Changes Workflow

A context SHALL be **invisible** when it is a channelless cron dispatch (a synthetic `channelless:<jobId>` channel with no bound Slack channel, per `src/channelless.ts`). In an invisible context the Changes Workflow SHALL be unavailable and `auto`-execution of change / config / update / skill intents SHALL be suppressed, while channelless `post_to` auto-delivery SHALL be unaffected (channelless dispatch depends on it).

#### Scenario: Every other context is visible
- **WHEN** a turn is processed as a mention, DM, reaction, thread reply, auto-respond reply, or channel-bound scheduled run
- **THEN** the context is visible

### Requirement: Active-Change Waiting Marker

The system SHALL record a mode-neutral "waiting for execution capacity" marker on the active-change runtime state, driven solely by the worker pool's existing `onQueued` acquire seam: set when an acquire enqueues and cleared when a worker is handed out, so consumers (e.g. `find_changes`) can tell a parked change from an actively-running one without consulting pool internals. A model that does not enqueue acquires SHALL leave the marker unset.

#### Scenario: Marker set when acquire enqueues
- **WHEN** a change request's `acquire` enqueues and the pool invokes `onQueued`
- **THEN** the system records a waiting marker on that change's active runtime state

#### Scenario: Marker cleared when worker acquired
- **WHEN** the enqueued `acquire` resolves and a worker is handed to the change
- **THEN** the system clears the waiting marker before execution proceeds

#### Scenario: Marker never set in non-enqueueing model
- **GIVEN** a worker pool that hands out a worker immediately without enqueuing (disposable pool)
- **WHEN** a change request acquires a worker
- **THEN** `onQueued` is not invoked (the disposable pool never fires it) and the waiting marker is never set
- **AND** the abstraction degenerates rather than branching on pool model

### Requirement: Active-Change Freshness Exposure

The active-change runtime snapshot consumed by query tools SHALL expose `lastActivityAt` (the timestamp of the most recent status or PR-URL update) alongside the existing `startedAt`, so freshness can be derived without changing how active changes are tracked.

#### Scenario: Snapshot includes last-activity timestamp
- **WHEN** the active-change snapshot is produced for an in-flight change
- **THEN** it includes `lastActivityAt` reflecting the most recent status/PR update
- **AND** it continues to include the existing `startedAt`

### Requirement: Failed Change Status Is Recoverable

The `failed` status SHALL NOT be terminal. The follow-up guard SHALL admit the recovery commands (`continue`, `restart`, `discard`) when the change status is `failed`, while continuing to reject all other follow-up commands (`review`, `update`, `merge`, `close`) on a failed change. `completed` and `cancelled` SHALL remain terminal for every command.

#### Scenario: Recovery command admitted on failed change

- **GIVEN** a session whose `activeChange.status` is `failed`
- **WHEN** `handleFollowUp` receives a recovery command
- **THEN** the command proceeds instead of returning the terminal-status error

#### Scenario: Non-recovery command still rejected on failed change

- **GIVEN** a session whose `activeChange.status` is `failed`
- **WHEN** `handleFollowUp` receives `review`, `update`, `merge`, or `close`
- **THEN** it returns an error stating the change failed and offering the recovery actions

#### Scenario: Completed and cancelled remain terminal

- **GIVEN** a session whose `activeChange.status` is `completed` or `cancelled`
- **WHEN** `handleFollowUp` receives any command, including recovery commands
- **THEN** it returns the terminal-status error

#### Scenario: Failed session retains its active change for recovery

- **GIVEN** a change whose execution failed
- **WHEN** the failure is recorded
- **THEN** the session's `activeChange` (branch, repo, worktree, persisted state) is retained, not cleared

### Requirement: Change Session Adoption

When a continuation (`continue_existing_pr`) targets a branch whose change session is alive under ANOTHER conversation's sessionId, the workflow SHALL re-home that session into the requesting conversation instead of creating a new change session. Exactly one session SHALL reference a branch at any time. Adoption SHALL be refused while the owning session is live and SHALL be permitted only to the change's owning user or an admin+.

#### Scenario: Continue a channel-thread change from a DM

- **GIVEN** user U created a change in channel thread A that reached `pr_created`, with no run executing
- **WHEN** U asks to continue that PR in a DM and the staged continuation executes
- **THEN** the existing change session is re-homed to the DM conversation (same `activeChange` object — status, `prUrl`, `sdkSessionId`, verification counters)
- **AND** the session ref (channel/threadTs/user) is rebound to the DM conversation
- **AND** the worker's claim (if a worker holds the branch) is reassigned to the DM sessionId without any release, branch switch, or install step
- **AND** the continuation executes as a follow-up that resumes the adopted `sdkSessionId`, so the worker Claude retains its conversational context

#### Scenario: Adoption survives a restart

- **GIVEN** a change session was adopted into a DM
- **WHEN** the process restarts and change sessions are restored
- **THEN** the restored session is bound to the DM conversation (the branch-keyed persisted session was rewritten with the new channel/threadTs on its next state write)

#### Scenario: Live session refuses adoption

- **GIVEN** the owning session is live: a run handle is set, its status is actively-executing (`executing`/`reviewing`/`merging`), or it is parked in the acquire queue for a worker
- **WHEN** another conversation attempts to continue the branch
- **THEN** adoption is refused without mutating any state
- **AND** the user-facing message names the claiming conversation (channel from the session ref), with a generic fallback when the ref is unavailable

#### Scenario: Adoption is owner-or-admin gated

- **GIVEN** the change session's owning user is U1
- **WHEN** user U2 (dev, not admin) attempts to continue the branch from their own conversation
- **THEN** adoption is refused and the refusal names the owner
- **AND** an admin+ user is permitted to adopt

#### Scenario: Old conversation answers with a tombstone

- **GIVEN** a change session was adopted away from thread A
- **WHEN** a change action button is clicked in thread A
- **THEN** the reply says the change moved to the new conversation (naming the channel) instead of a generic no-active-change error
- **AND** after a process restart the tombstone is gone and the click degrades to the existing no-active-change message

#### Scenario: Adopted failed change keeps its recovery ladder

- **GIVEN** the owning session's change status is `failed` with no live handle
- **WHEN** it is adopted into another conversation
- **THEN** the adopted session carries the `failed` status and `verificationAttempts`, and the recovery actions (Continue / Start over / Discard) work from the new conversation

#### Scenario: Adopted cold change re-acquires preserving PR commits

- **GIVEN** an adopted change whose worker was idle-released (no worker holds the branch)
- **WHEN** the continuation follow-up re-acquires a worker
- **THEN** the acquire uses resume-from-remote-branch mode, so the PR's pushed commits are preserved

### Requirement: Orphaned Claim Fallback

When acquiring a worker collides with a busy worker whose `claimedBy` sessionId has NO `activeChange` (the owning session expired or was not restored), the workflow SHALL detach the stale claim via the idle sweep's clean-detach mechanics and retry the acquire exactly once, instead of failing. Because adoption handles every case where the owning session still exists, this fallback applies only to orphans; a second collision after the retry SHALL surface as the live-claim refusal, never a loop.

#### Scenario: Orphaned claim is detached and the acquire retried

- **GIVEN** a busy worker holds branch `B` and its `claimedBy` sessionId has no `activeChange`
- **WHEN** a continuation or change acquires branch `B` and hits the "already in flight" collision
- **THEN** the workflow detaches the worker via the clean-detach path with unpushed commits treated as dirty (no session state exists to prove they are safe)
- **AND** retries the acquire once, which claims the worker for the requesting session

#### Scenario: Dirty orphan quarantines instead of releasing

- **GIVEN** an orphaned claim whose worker has modified tracked files (or unpushed commits)
- **WHEN** the fallback attempts the clean detach
- **THEN** the worker is quarantined per the existing dirty-quarantine path (owner DM, Home-Tab restore)
- **AND** the acquiring change fails with the quarantine explanation rather than retrying

#### Scenario: Fallback never loops

- **GIVEN** the fallback detached an orphaned claim
- **WHEN** the retried acquire collides again (another session claimed the branch in the interim)
- **THEN** the second collision surfaces as the live-claim refusal with no further retry

### Requirement: Workspace Acquire Failure Is Recorded

When a change cannot get a workspace (worker pool error, branch switch or setup failure), the system SHALL append the error to the change's execution log, persist the change's status as `failed`, and release any worker it had already been handed, so its persisted state never stays mid-run and no worker stays claimed after the run ended.

#### Scenario: Acquire fails before the run starts

- **WHEN** a change's workspace acquire fails with "Unable to create index.lock"
- **THEN** the change's execution log contains that error
- **AND** its persisted state is `failed`, not `executing`
- **AND** the requester sees the failure as today

#### Scenario: Setup fails after the worker was handed out

- **GIVEN** the pool handed the change a worker
- **WHEN** the change's own workspace setup step then fails
- **THEN** the worker is released back to the pool
- **AND** the change's persisted state is `failed`

#### Scenario: A recording borrowing the channel's worker fails setup

- **GIVEN** a recording run that borrows the code channel's worker under the channel's claim
- **WHEN** its workspace setup fails
- **THEN** the borrowed worker is not released, and the channel's change keeps it

### Requirement: A successful run settles the change's status

When a worker run succeeds and the change has a PR, the system SHALL set the change's status to `pr_created`, whether the run opened the PR or it existed before the run. A successful run SHALL NOT leave the change in `executing`, `reviewing` or `merging`.

#### Scenario: Run on an existing PR without a new push

- **GIVEN** a change that started with an existing PR
- **WHEN** its worker run succeeds without calling `ensure_pr`
- **THEN** the change's status is `pr_created` and its worker is no longer reported busy

#### Scenario: Run that opens the PR

- **WHEN** a worker run opens the change's PR and succeeds
- **THEN** the change's status is `pr_created`

