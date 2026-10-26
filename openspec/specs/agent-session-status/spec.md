# agent-session-status Specification

## Purpose
Shows that Clack is working on a Slack thread through the thread's agent session status, a loading indicator with a native Stop button, from the moment Clack starts considering a message until it is done.

## Requirements

### Requirement: Working Indicator Surfaces

The system SHALL mark a thread's agent session `processing` while it works there, on these thread surfaces only: thread auto-respond (a channel conversation continued in a thread included), @mentions (investigation rounds on their main surface included), and DMs under `dmType: "agent"`, button continuations of their sessions included. The thread root SHALL be the message's `thread_ts`, or its own ts when it has none. Other triggers SHALL never set a status.

#### Scenario: Button continuation shows the indicator
- **WHEN** a user clicks Retry, a choice or a follow-up suggestion in a covered session
- **THEN** the thread's agent session is `processing` until that turn ends

#### Scenario: Thread auto-respond shows the indicator
- **WHEN** a message arrives in a thread whose Clack session is engaged
- **THEN** the thread's agent session is set to `processing`

#### Scenario: Top-level @mention uses the mention as the thread root
- **WHEN** a user @mentions Clack in a top-level channel message
- **THEN** the agent session is set to `processing` with the mention's ts as `thread_ts`

#### Scenario: Excluded triggers set no status
- **WHEN** a turn runs for a reaction, a scheduled job, a top-level auto-respond rule, a top-level channel-conversation message, a plugin-opened thread conversation, a `dmType: "assistant"` or `"classic"` DM, or a worker-mode run
- **THEN** no agent session status call is made for it

### Requirement: Indicator Covers Pre-Analysis

The system SHALL set the thread's agent session `processing` before the pre-analysis call for a message in a thread whose Clack session is engaged, and keep it until the verdict. A skip, a stop verdict or a pre-analysis failure SHALL return it to `active`; a respond verdict SHALL keep it `processing` into the turn with no `active` in between. A message in any other thread SHALL set no status.

#### Scenario: Thread without an engaged session shows nothing
- **WHEN** a message arrives in a thread with no Clack session, or whose session is disengaged
- **THEN** no agent session status call is made for it

#### Scenario: Skip verdict flashes the indicator
- **WHEN** pre-analysis of a thread message returns skip
- **THEN** the agent session was `processing` during the call
- **AND** is set to `active` after it

#### Scenario: Respond verdict hands over without a gap
- **WHEN** pre-analysis returns respond
- **THEN** the agent session stays `processing` until the turn it starts ends
- **AND** no `active` status is sent between the verdict and the turn

#### Scenario: "always" attention still shows the indicator
- **WHEN** a thread message arrives in a session at attention level `always`, which skips pre-analysis
- **THEN** the agent session is `processing` for the turn

### Requirement: Indicator Covers The Whole Turn

The system SHALL keep the agent session `processing` from the start of a turn on a covered surface until the turn ends, whether it answers, skips, errors or is stopped, and SHALL then set it `active`. The indicator SHALL stay on while the task card is open.

#### Scenario: Indicator alone before the first visible tool
- **WHEN** a thread turn has not yet run a visible tool
- **THEN** the agent session is `processing` and no task card is posted

#### Scenario: Indicator stays while the card streams
- **WHEN** the first visible tool opens the task card
- **THEN** the agent session stays `processing` until the turn ends

#### Scenario: Turn end returns to active
- **WHEN** the turn delivers an answer, calls `skip_response`, errors, or is stopped
- **THEN** the agent session is set to `active`

### Requirement: Indicator Replaces The Acknowledgement Card

On a covered surface, the system SHALL defer the task card until the first visible tool by default, button continuations included, so the indicator replaces the immediate "Acknowledged, working on it…" card. A caller's explicit `deferProgress` SHALL still win.

#### Scenario: Mention answered without tools
- **WHEN** an @mention turn answers without running a visible tool
- **THEN** no task card or acknowledgement is posted, only the indicator and then the answer

#### Scenario: Retry on a covered surface defers
- **WHEN** a Retry button turn runs in a `threadReply` or `mentions` session
- **THEN** its task card opens only on the first visible tool

#### Scenario: Uncovered surface keeps the immediate card
- **WHEN** a reaction or `assistant` DM turn starts
- **THEN** the task card opens immediately with its acknowledgement row

### Requirement: One Indicator Per Thread

The system SHALL track working holders per thread: the first holder sets `processing`, and `active` is sent only when the last holder ends. Overlapping work on one thread (a pre-analysis during a live run, a queued turn starting as a run ends) SHALL never set `active` while other work is still going.

#### Scenario: Pre-analysis during a live run
- **WHEN** a message is pre-analysed in a thread whose run is still going and the verdict is skip
- **THEN** the agent session stays `processing` until the run ends

#### Scenario: Queued turn follows a finished run
- **WHEN** a run ends and a queued turn on the same thread starts
- **THEN** the agent session stays `processing` without an `active` in between

### Requirement: Indicator Keepalive

While a thread holds the indicator, the system SHALL re-send `processing` at an interval shorter than two minutes, so a long turn never loses the indicator to a Slack-side timeout. The keepalive SHALL stop when the last holder ends.

#### Scenario: Long silent turn keeps the indicator
- **WHEN** a covered turn runs longer than two minutes without posting
- **THEN** `processing` has been re-sent within every two-minute window

#### Scenario: Keepalive stops with the work
- **WHEN** the last holder for a thread ends
- **THEN** no further `processing` call is made for that thread

### Requirement: Indicator Calls Are Best-Effort

Every agent session status call SHALL be best-effort: a failure SHALL be logged at debug and SHALL never fail, delay or change a turn or a pre-analysis verdict.

#### Scenario: Status failure does not affect the answer
- **WHEN** `agents.sessions.setStatus` fails
- **THEN** the turn runs and delivers exactly as it would have with the call succeeding

### Requirement: Stop Button Cancels Current Work

The system SHALL subscribe to `agent_session_stopped`. On that event the system SHALL stop the thread's live run and drop the outcome of any pre-analysis in progress on the thread; the session SHALL return to `active` once that work has unwound, or at once when there is none. It SHALL NOT disengage the thread, close a channel conversation, stop a worker run, or drop queued turns.

#### Scenario: Stop during a run
- **WHEN** a user clicks Stop while a run is going in the thread
- **THEN** the run is stopped as a user stop
- **AND** the agent session is set to `active` when the run has ended, and `processing` is not re-sent after that
- **AND** the thread's attention level is unchanged, so the next message is pre-analysed as usual

#### Scenario: Stop during pre-analysis
- **WHEN** a user clicks Stop while a thread message is being pre-analysed
- **THEN** no turn starts for that message, whatever the verdict

#### Scenario: Stop with nothing running
- **WHEN** an `agent_session_stopped` event arrives for a thread with no live work
- **THEN** the agent session is set to `active` and nothing else happens

#### Scenario: Queued turns survive the stop
- **WHEN** a user clicks Stop on a run that has queued turns behind it
- **THEN** the queued turns start as they do when a run ends
