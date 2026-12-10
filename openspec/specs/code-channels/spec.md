# code-channels Specification

## Purpose
Runs each Changes Workflow branch in its own Slack code channel as one worker, where people talk to the change directly, from acceptance until the PR merges or closes.
## Requirements
### Requirement: Code channels configuration

The system SHALL read `codeChannels` from the boot config through a fail-fast schema with `enabled` (boolean, default `false`), `privacy` (`"origin"` or `"private"`, default `"origin"`) and `attention` (`"always"`, `"high"` or `"medium"`, default `"medium"`). With `enabled` off, no change creates or uses a code channel.

#### Scenario: Feature off

- **WHEN** `codeChannels.enabled` is absent or `false` and a change is accepted
- **THEN** no `agents.conversations.*` call is made and the change runs in its thread

#### Scenario: Invalid privacy value

- **WHEN** `codeChannels.privacy` is a value other than `"origin"` or `"private"`
- **THEN** boot fails with a config error naming `codeChannels.privacy`

#### Scenario: Invalid attention value

- **WHEN** `codeChannels.attention` is a value other than `"always"`, `"high"` or `"medium"`
- **THEN** boot fails with a config error naming `codeChannels.attention`

#### Scenario: Attention absent

- **WHEN** `codeChannels.attention` is absent
- **THEN** code channels gate unmentioned messages at `"medium"`

#### Scenario: Attention changed on reload

- **WHEN** `codeChannels.attention` is edited and the config reloads without a process restart
- **THEN** the next message in any open code channel is gated at the new value

### Requirement: Manifest declares code channels

When `codeChannels.enabled` is `true`, the generated manifest SHALL declare the `code_channels` feature, request the `code_channels:manage` and `canvases:write` bot scopes and subscribe to the `message.session` bot event. It SHALL NOT subscribe to `code_channel_action`, which the manifest does not accept, and it SHALL NOT request `channels:write.invites` or `groups:write.invites`.

#### Scenario: Manifest with code channels on

- **WHEN** the manifest is generated with `codeChannels.enabled: true`
- **THEN** it contains `features.code_channels`, the `code_channels:manage` and `canvases:write` scopes, and the `message.session` event, and no `code_channel_action` event

#### Scenario: Manifest with code channels off

- **WHEN** the manifest is generated without `codeChannels.enabled`
- **THEN** it has no `code_channels` feature, `code_channels:manage` scope or `message.session` event

### Requirement: One code channel per change branch

With code channels enabled, accepting an implement change SHALL open a code channel for its `(repo, branch)` before the worker starts, unless one is already open for it, and accepting an open-channel request SHALL open one with no work session. Each `(repo, branch)` SHALL have at most one open code channel. Tester runs SHALL NOT open or use a code channel.

#### Scenario: Change accepted

- **WHEN** a user accepts an implement change on a branch with no open code channel
- **THEN** a code channel is created for the branch and recorded before the worker starts

#### Scenario: Change accepted on a branch with an open channel

- **WHEN** a change is accepted on a branch whose code channel is open
- **THEN** no new channel is created and the request is forwarded to that channel's worker

#### Scenario: Open-channel request accepted

- **WHEN** a user accepts an open-channel request on a branch with no open code channel
- **THEN** a code channel is created and recorded for the branch, and no worker run starts

#### Scenario: Retried creation

- **WHEN** creation is retried after a restart or a repeated trigger
- **THEN** the same channel is returned and recorded once

#### Scenario: Tester run

- **WHEN** a tester run starts on a branch with an open code channel
- **THEN** the tester run posts in its own thread and the code channel is unchanged

### Requirement: Code channel origin and privacy

The system SHALL create a code channel with, as its origin, the message the action happened on: the message whose button was clicked, the message reacted to, or the message a cron run posted. With `privacy: "origin"` the channel's privacy follows the origin; with `"private"` the channel is private. Without an origin message the channel is named after the branch.

#### Scenario: Accept clicked in a private channel

- **WHEN** a user clicks Accept on a proposal in a private channel with `privacy: "origin"`
- **THEN** the code channel is private, its origin is the proposal message, and members of that channel can join it from the origin card

#### Scenario: Run with no origin message

- **WHEN** a change has no Slack message to use as origin (a silent cron run)
- **THEN** the code channel is created without an origin, named after the branch

#### Scenario: Forced private

- **WHEN** `codeChannels.privacy` is `"private"` and the origin channel is public
- **THEN** the code channel is created private

### Requirement: Clack never invites members

The system SHALL NOT call any member-invite method on a code channel. People enter a code channel through Slack's origin-author auto-invite or by joining it.

#### Scenario: Requester is not the origin author

- **WHEN** a user clicks Accept on Clack's proposal message
- **THEN** the system makes no invite call, and the user can join from the origin card

### Requirement: Fallback when a code channel cannot be created

When creating a code channel fails for any reason, the system SHALL run the change in its originating thread as it does with code channels disabled, and log the Slack error. The failure SHALL NOT fail or delay the change.

#### Scenario: Slack Connect origin

- **WHEN** creation returns `origin_channel_externally_shared`
- **THEN** the change runs in its thread and no code channel is recorded for the branch

#### Scenario: Feature disabled in the workspace

- **WHEN** creation returns `feature_disabled` or `user_not_enabled`
- **THEN** the change runs in its thread

### Requirement: One worker per code channel

A code channel's work session SHALL have one worker session for its lifetime: every run in the session resumes the same worker conversation. When the worker's worktree was released while idle, the next run SHALL re-acquire it on the branch. A work session started after a release SHALL begin a new worker conversation.

#### Scenario: Second run resumes the worker

- **WHEN** a run starts in a code channel whose worker ran before in the same work session
- **THEN** the worker resumes its earlier conversation

#### Scenario: Worktree released while idle

- **WHEN** a run starts in a code channel whose worker was detached by the idle release
- **THEN** the worktree is re-acquired on the branch's remote head and the run proceeds

#### Scenario: New session after a release

- **WHEN** work starts in a code channel whose previous work session was released
- **THEN** the run starts a new worker conversation on the branch's remote head

### Requirement: Human messages in a code channel reach Clack

Each human message in a recorded code channel, top-level or threaded, SHALL reach Clack's reply gate without an @mention, with the channel's change as its context. A threaded message's turn SHALL carry the thread's parent message: its text and file titles. Bot, system and origin-context messages SHALL be ignored, even when they mention Clack, as SHALL messages in a code channel that is not recorded.

#### Scenario: Message without a mention

- **WHEN** a user posts a question about the change in a code channel without mentioning Clack
- **THEN** the reply gate judges it meant for Clack and Clack takes it as a turn about that channel's change

#### Scenario: Reply under a recording clip

- **WHEN** a user replies "the button overlaps the header here" in the thread of a recording clip
- **THEN** Clack's turn includes the clip's description and title, so the reply is understood as feedback on that clip

#### Scenario: Thread parent cannot be read

- **WHEN** the thread's parent message cannot be fetched
- **THEN** the reply still goes through the reply gate, and a turn runs without the parent's context

#### Scenario: Origin-context message

- **WHEN** Slack posts the "Context from" message quoting the origin, under the origin author's name, and the quote mentions Clack
- **THEN** Clack does not reply to it, either as a code-channel turn or as a mention

#### Scenario: View added notice

- **WHEN** Slack posts an `agent_view_added` message in the channel
- **THEN** Clack does not reply to it

#### Scenario: Explicit mention in a code channel

- **WHEN** a user @mentions Clack with a question in a recorded code channel
- **THEN** the mention handler does not answer it, and the message is answered exactly once as a code-channel turn

#### Scenario: Another agent's code channel

- **WHEN** a message arrives in a code channel that has no record for any branch
- **THEN** the system does not respond to it

### Requirement: Code channel turns respect repo read access

A code-channel turn from a user whose role is below the repository's read threshold SHALL get a refusal and no detail about the change: no answer from the code, the diff or the worker's progress, and nothing forwarded.

#### Scenario: User without repo read access

- **WHEN** a user whose role is below the repository's `read` threshold posts in its code channel
- **THEN** Clack replies that they lack access to that repository, and reveals nothing about the change

### Requirement: Clack answers questions itself

In a code channel turn, Clack SHALL answer questions and discussion itself, in a thread on the message it answers, without involving the worker. It SHALL be able to read the worker's progress: whether it runs, its latest milestones, its recent steps and the files changed so far.

#### Scenario: Progress question while the worker runs

- **WHEN** a user asks "what's the progress?" in a code channel while the worker runs
- **THEN** Clack answers in a thread on that message from the worker's progress, and the worker run is not interrupted

#### Scenario: Question while idle

- **WHEN** a user asks about the change while no worker runs
- **THEN** Clack answers in a thread without starting a worker run

### Requirement: Clack forwards change requests to the worker

When a message in a code channel asks for work on the change and comes from a dev+ user with write access to the repository or from one of the channel's helpers, Clack SHALL forward it to the worker. A running worker SHALL take the request into its live run without interruption. An idle worker SHALL start a run. Other users' requests SHALL NOT be forwarded. A plugin's request SHALL follow the plugin request rule instead.

#### Scenario: Request while the worker runs

- **WHEN** a dev+ user posts "also handle the empty case" while the worker runs
- **THEN** the request joins the live worker run and the run continues

#### Scenario: Request while idle

- **WHEN** a dev+ user posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Request after the change failed

- **WHEN** a dev+ user posts a change request in a code channel whose change failed
- **THEN** the change resumes on its branch with the request as Continue instructions, keeping the work already in the workspace

#### Scenario: Request after the change was stopped

- **WHEN** a dev+ user posts a change request in a code channel whose change was stopped
- **THEN** a fresh worker run starts on the channel's branch with the request, the plan canvas's current plan when there is one, and the branch's remote head when it has been pushed, with the channel's PR as its PR when there is one

#### Scenario: Request with no change left

- **WHEN** a dev+ user posts a change request in a code channel whose change is neither in memory nor persisted
- **THEN** a fresh worker run starts on the channel's branch, as for a stopped change

#### Scenario: Two requests while nothing runs

- **WHEN** two dev+ users post change requests in a code channel with no live run at nearly the same time
- **THEN** exactly one run starts, and the second request gets the busy answer or joins that run

#### Scenario: Request from a member

- **WHEN** a user below dev who is not a helper of the channel asks for a change in a code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

#### Scenario: Request from a helper

- **WHEN** a helper of the channel posts a change request while no worker runs
- **THEN** a worker run starts with that request

#### Scenario: Dev below the write threshold

- **WHEN** a dev whose role is below the repository's `write` threshold asks for a change in its code channel
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

### Requirement: Merge and close need confirmation

In a code channel, merging or closing the PR SHALL run only after a dev+ user confirms it with a button. Forwarding SHALL never merge or close the PR. A dev+ user with write access or a helper of the channel SHALL get the confirm button when they ask; anyone else SHALL get no confirm button.

#### Scenario: Merge requested in a message

- **WHEN** a dev+ user posts "merge it" in a code channel
- **THEN** Clack posts a confirm button, and the merge runs only when a dev+ user clicks it

#### Scenario: Merge requested by a member

- **WHEN** a user below dev who is not a helper of the channel asks to merge or close in a code channel
- **THEN** Clack posts no confirm button and answers that only developers can do this

#### Scenario: Merge requested by a helper

- **WHEN** a helper of the channel posts "merge it"
- **THEN** Clack posts a confirm button, and a click from the helper is refused while a click from a dev+ user runs the merge

### Requirement: Worker output in a code channel

Each worker run or recording in a code channel SHALL post a top-level start message naming who asked and what for, and SHALL show its task card in that message's thread, under the same rules as a thread worker's card. A request that joins a live run SHALL update that run's card. A worker run SHALL post its milestones and its end-of-run result as top-level messages; where a recording posts is set by the recording delivery requirement.

#### Scenario: Run starts

- **WHEN** a worker run starts in a code channel
- **THEN** a top-level message names the requester and the request, and the run's task card appears in its thread once the card's thresholds are met

#### Scenario: Long run

- **WHEN** a run lasts longer than a Slack stream can stay open
- **THEN** the task card in the thread stays current until the run ends

#### Scenario: Request joins a live run

- **WHEN** a dev+ user's request joins a running worker
- **THEN** no new start message posts, and the run's existing card keeps updating

#### Scenario: Worker milestone

- **WHEN** the worker reports a milestone during a run in a code channel
- **THEN** the milestone is a top-level message in the channel

#### Scenario: Run succeeds

- **WHEN** a worker run in a code channel ends successfully
- **THEN** a top-level message posts the run's summary and the PR link

#### Scenario: Run fails

- **WHEN** a worker run in a code channel fails
- **THEN** a top-level message posts the failure with the recovery offer (continue, start over, discard)

### Requirement: Code channel status follows the change

The system SHALL set the code channel's agent session status at channel level: `processing` while a worker run or a Clack turn runs, `active` while the change waits on people or the channel has no work session, `suspended` when the change has failed, and `closed` when the PR is merged or closed. Status calls SHALL be best-effort and never fail the change.

#### Scenario: Worker running

- **WHEN** a worker run starts in the channel
- **THEN** the status is `processing` until the run ends

#### Scenario: PR waiting for review

- **WHEN** a run ends with the PR open
- **THEN** the status is `active`

#### Scenario: Run failed

- **WHEN** a run ends with the change `failed`
- **THEN** the status is `suspended`

#### Scenario: Channel opened without work

- **WHEN** a code channel opens with no work session
- **THEN** the status is `active`

### Requirement: Code channel context bar

The system SHALL keep the code channel's context bar showing the change as one `repo · branch` item, its label capped at 128 characters. Once the PR exists, it SHALL also show a link to the PR and the **Rebase**, **Read reviews** and **Test** actions. A channel with no work session and no PR SHALL show **Start work**. While the worker or a test run runs, the bar SHALL show no action. When the channel is archived, the actions SHALL be removed.

#### Scenario: Before the PR exists

- **WHEN** the code channel is created for an accepted change
- **THEN** its context bar shows the `repo · branch` item and no action

#### Scenario: No work session and no PR

- **WHEN** a code channel has no work session and no PR
- **THEN** its context bar shows the `repo · branch` item and the Start work action

#### Scenario: No work session with a PR

- **WHEN** a code channel has no work session and a PR
- **THEN** its context bar shows the `repo · branch` item, the PR link, and the Rebase, Read reviews and Test actions

#### Scenario: PR opened

- **WHEN** the worker opens the PR and its run ends
- **THEN** the context bar shows the `repo · branch` item, a link to the PR URL, and the Rebase, Read reviews and Test actions

#### Scenario: Worker running

- **WHEN** a worker run or a test run starts in a channel with a PR
- **THEN** the context bar shows the `repo · branch` item and the PR link without actions, and the actions return when the run ends, whatever its outcome

#### Scenario: Bar set before the rename

- **GIVEN** a code channel whose bar was set before the action was renamed to Test
- **WHEN** nothing has set the bar again
- **THEN** it still shows the Record label, and clicking it is handled like Test, until the channel's next run sets the bar

#### Scenario: Long branch name

- **WHEN** the `repo · branch` label is longer than 128 characters
- **THEN** it is cut to 128 characters ending with `…`, and the bar is still set

#### Scenario: Channel archived

- **WHEN** the code channel is archived
- **THEN** its context bar shows the `repo · branch` item and the PR link, without actions

### Requirement: Context bar actions are forwarded to the worker

Clicking Rebase or Read reviews SHALL forward a fixed request to the channel's worker, like a forwarded message. **Rebase** asks the worker to rebase onto the default branch, resolve conflicts and force-push with lease. **Read reviews** runs one review round: the worker reads the PR's feedback, fixes what improves the code, pushes, replies on each review thread and posts a round comment. A click from a user who cannot forward SHALL get an ephemeral notice and forward nothing.

#### Scenario: Rebase clicked while idle

- **WHEN** a dev+ user clicks Rebase while no worker runs
- **THEN** a worker run starts that rebases the branch onto the default branch and force-pushes with lease

#### Scenario: Read reviews clicked while running

- **WHEN** a dev+ user runs `/reviews` while the worker runs
- **THEN** the request to address the review comments joins the live run

#### Scenario: Click without permission

- **WHEN** a user below dev who is not a helper of the channel clicks an action
- **THEN** nothing is forwarded and the user gets an ephemeral notice

#### Scenario: Helper runs /rebase

- **WHEN** a helper of the channel runs `/rebase` while no worker runs
- **THEN** a worker run starts that rebases the branch

### Requirement: Code channel views

The system SHALL show a diff view of the branch against its base branch, refreshed during and after each worker run, and a plan view when the accepted change carries a plan. It SHALL NOT set a `pull_request` view, which Slack rejects with `invalid_view_type`; the PR reaches the channel through the context bar and the agent resource. A diff over the view size limit SHALL be cut to fit and say so.

#### Scenario: Diff during a run

- **WHEN** the worker reports a milestone after changing files
- **THEN** the diff view shows the branch's current diff against its base branch

#### Scenario: Oversized diff

- **WHEN** the branch's diff is larger than the view size limit
- **THEN** the diff view shows a cut diff and states that it was cut

#### Scenario: No pull-request view

- **WHEN** the worker opens the PR
- **THEN** no `pull_request` view is set, and the PR shows in the context bar and as the agent resource

#### Scenario: Plan view

- **WHEN** the accepted change carries a plan
- **THEN** the code channel has a plan canvas and a plan-steps view showing it

### Requirement: Origin thread outcome

The system SHALL post the change's final outcome (PR merged or closed) in the originating thread. It SHALL NOT post a link to the code channel there, because Slack already marks the origin message with the session and a card for the channel. No other change output SHALL post in the originating thread.

#### Scenario: Channel created

- **WHEN** a code channel is created for a change started from a thread
- **THEN** Clack posts nothing in that thread, and the thread shows Slack's own session line and channel card

#### Scenario: PR merged

- **WHEN** the branch's PR is merged
- **THEN** the originating thread gets one message with the outcome

### Requirement: Archive on merge or close

When the branch's PR is merged or closed, or the change is discarded or done, the system SHALL post a summary in the code channel, set the status to `closed`, archive the channel with that summary, release the worker, and mark the record archived with the time and how it ended (`merged`, `closed`, `discarded` or `done`). A later change on the same branch SHALL get a new code channel.

#### Scenario: PR merged externally

- **WHEN** the completion monitor finds the branch's PR merged
- **THEN** the code channel gets a summary message, its status becomes `closed`, it is archived, and its record is marked archived with the outcome `merged`

#### Scenario: PR closed without merging

- **WHEN** the completion monitor finds the branch's PR closed without a merge
- **THEN** the channel is archived and its record is marked archived with the outcome `closed`

#### Scenario: Change marked done

- **WHEN** a done confirmed in the code channel succeeds
- **THEN** the channel is archived and its record is marked archived with the outcome `done`

#### Scenario: Change discarded

- **WHEN** a discard confirmed in the code channel succeeds
- **THEN** the channel is archived and its record is marked archived with the outcome `discarded`

#### Scenario: Change after archive

- **WHEN** a change is accepted on a branch whose code channel is archived
- **THEN** a new code channel is created for it

### Requirement: Plugin change outcomes carry the code channel

The change outcome delivered to the plugin that requested a change SHALL include the code channel id when the change used a code channel.

#### Scenario: Plugin change with a code channel

- **WHEN** a change requested by a plugin ends and it ran in a code channel
- **THEN** the outcome the plugin receives includes that channel's id

#### Scenario: Plugin change without a code channel

- **WHEN** a change requested by a plugin ends and it ran in its thread
- **THEN** the outcome has no code channel id

### Requirement: Stop button stops the worker

In a code channel, Slack's Stop button SHALL stop the channel's live worker run without archiving the channel or disengaging it. When nothing runs in the channel, the person who stopped SHALL be told so.

#### Scenario: Stop while the worker runs

- **WHEN** a user clicks Stop in a code channel while its worker runs
- **THEN** the worker run stops, the stopped result posts top-level, and the channel stays open for follow-ups

#### Scenario: Stop with nothing running

- **WHEN** a user clicks Stop in a code channel where no worker run or recording runs
- **THEN** that user gets an ephemeral notice that nothing was running, and nothing else changes

### Requirement: Summary message and PR resource

The code channel SHALL point its summary message at the latest run result. Once the branch has an open PR, it SHALL set the PR as the channel's agent resource and record it on the channel, including when the run that opened it failed. A channel opened for an existing branch SHALL look up that branch's open PR when it opens.

#### Scenario: Run result becomes the summary

- **WHEN** a worker run's result posts in the code channel
- **THEN** the channel's summary message is set to that result message

#### Scenario: PR becomes the resource

- **WHEN** the worker opens the PR
- **THEN** the channel's agent resource is the PR, with its URL and title

#### Scenario: Run fails after opening the PR

- **WHEN** a worker run opens the PR and then fails
- **THEN** the PR is the channel's resource and recorded on the channel, and `/test` accepts it

#### Scenario: Channel opened on an existing PR

- **WHEN** a code channel opens for an existing branch with an open PR, with or without a work session
- **THEN** the PR becomes the channel's resource when the channel opens
- **AND** `/test` and the PR link work at once

#### Scenario: Existing branch with no open PR

- **WHEN** a code channel opens for an existing branch that has no open PR, or the lookup fails
- **THEN** the channel opens without a PR, and the lookup failure is logged

### Requirement: Code channel slash commands

Each code channel SHALL register the agent commands `progress`, `start`, `rebase`, `reviews`, `test`, `untest`, `merge`, `close-pr` (Slack reserves `close`), `done`, `release` and `helpers`, and boot SHALL register them again for every open channel. Every command but `progress` SHALL accept a dev+ user with write access, and all but `done` and `release` a helper.

#### Scenario: What each command does

- **WHEN** an allowed user runs a code channel command
- **THEN** `progress` answers privately, `start` starts work, `rebase` and `reviews` are forwarded like the bar actions, `test` makes a test request, `untest` turns the auto-test setting off, and `merge`, `close-pr` and `done` post a confirm button

#### Scenario: Progress command

- **WHEN** a user runs `/progress` in a code channel
- **THEN** they get a private reply with the worker's state, recent milestones and the PR link

#### Scenario: Progress with no work session

- **WHEN** a user runs `/progress` in a code channel with no work session
- **THEN** they get a private reply that no work session is attached, with the PR link when there is one

#### Scenario: Merge command by a member

- **WHEN** a user below dev who is not a helper of the channel runs `/merge` in a code channel
- **THEN** they get a private refusal and no confirm button is posted

#### Scenario: Done command

- **WHEN** a dev+ user runs `/done` and confirms it while no worker run is live
- **THEN** the change is completed, its workspace is released, its PR is left as it is and the channel is archived

#### Scenario: Done command by a helper

- **WHEN** a helper of the channel runs `/done`
- **THEN** they get a private refusal and no confirm button is posted

#### Scenario: Channel opened before the command existed

- **WHEN** the process boots with an open code channel whose commands lack `start`, `release`, `helpers` or `test`
- **THEN** the channel's commands are registered again with the full set, and no longer include `record`

#### Scenario: Registration fails for one channel

- **WHEN** registering commands fails for one open code channel at boot
- **THEN** the failure is logged, boot proceeds, and the other channels' commands are still registered

### Requirement: Plan canvas

When the accepted change carries a plan, the code channel SHALL show it as a canvas view open to comments. The worker SHALL be able to rewrite the plan, SHALL be instructed to rewrite it when the plan it follows changes, and each worker run SHALL receive the plan's unresolved comments.

#### Scenario: Comment on the plan

- **WHEN** a user comments on a plan section and the worker's next run starts
- **THEN** the run's instructions include that unresolved comment

#### Scenario: Worker updates the plan

- **WHEN** the worker rewrites the plan
- **THEN** the plan canvas shows the new content, and comments on unchanged sections stay anchored

#### Scenario: Plan changes during a run

- **WHEN** the worker departs from the plan during a run in a code channel
- **THEN** its instructions direct it to rewrite the plan canvas to match

### Requirement: Code channel records its requester

Each code channel SHALL record who requested it (a Slack user id, or `plugin:<name>` for a plugin) and whether it is private. A channel recorded without these fields SHALL be read as a private channel with no known requester.

#### Scenario: Channel opened by a dev

- **WHEN** a dev's accepted change opens a code channel
- **THEN** the channel records the dev's user id as its requester and its privacy

#### Scenario: Channel recorded before requesters were kept

- **WHEN** a code channel's record has no requester or privacy
- **THEN** it is treated as private with no known requester, and nothing else about it changes

#### Scenario: Boot backfills a missing privacy

- **WHEN** the process boots with an open code channel recorded without its privacy
- **THEN** its privacy is read from Slack and recorded
- **AND** a failed read leaves it missing

### Requirement: Plugin requests in an open code channel

A plugin's request forwarded into an open code channel SHALL NOT join a live run: while the worker runs or is busy, or a recording runs, nothing SHALL start or post and the plugin SHALL receive `busy`. An idle change with an open PR SHALL start an update run, and the plugin SHALL receive `started` with the channel id, then the run's outcome. A plugin request SHALL never resume or restart a change: a failed or stopped change, or none, gives `refused`.

#### Scenario: Idler request while a dev's run is live

- **WHEN** the idler stages a change on a branch whose code channel has a live worker run
- **THEN** the live run receives nothing, no run starts, and the idler receives a `busy` outcome naming the branch

#### Scenario: Idler request while the worker is idle

- **WHEN** the idler stages a change on a branch whose code channel has an idle worker
- **THEN** an update run starts in that channel with the idler's request
- **AND** the idler receives `started` with the channel id, then `succeeded` or `failed` when the run ends

#### Scenario: Idler request while the channel records

- **WHEN** the idler stages a change on a branch whose code channel is recording
- **THEN** no run starts, the channel gets no message, and the idler receives a `busy` outcome

#### Scenario: Channel with no change left

- **WHEN** a plugin's request reaches a code channel whose change is gone
- **THEN** nothing starts, the channel gets no message, and the plugin receives a `refused` outcome

#### Scenario: Idler request after the change failed

- **WHEN** the idler stages a change on a branch whose code channel's change failed
- **THEN** nothing starts, the channel gets no message, and the idler receives a `refused` outcome

### Requirement: Plugin requesters are never mentioned

A code-channel message that names a requester SHALL name a plugin requester as plain text: the plugin's name, never `<@plugin:…>`. A message posted for a plugin's request SHALL @mention no one, the channel's requester included. A human requester SHALL keep being @mentioned.

#### Scenario: Idler update run starts

- **WHEN** an update run starts in a code channel for the idler's request
- **THEN** its start message names the idler in plain text and contains no user mention

#### Scenario: Dev starts a command

- **WHEN** a dev starts `/rebase` in a code channel
- **THEN** the start message @mentions the dev

### Requirement: Code channel resolves its change from its own context

Every code-channel action SHALL act on the channel's change: the one in memory under its front session, otherwise the persisted change of its repository and branch, restored under that session. A restored change SHALL keep its status, except that a mid-run status with no live run SHALL become `failed`. A `completed` change, or one another session holds in memory, SHALL NOT be restored.

#### Scenario: Change cleared after a failed workspace acquire

- **GIVEN** a code channel whose change failed to acquire a workspace and is no longer in memory
- **WHEN** a dev+ user clicks Continue or posts a request in the channel
- **THEN** the change is restored from its persisted state as `failed` and the action runs on it

#### Scenario: Change lost to a restart

- **GIVEN** Clack restarted while a code channel's change was `executing`, `planning`, `reviewing` or `merging`, and did not restore it into memory
- **WHEN** a dev+ user acts on the change in the channel
- **THEN** the change is restored as `failed` and the action runs on it

#### Scenario: Change already in memory

- **WHEN** a code-channel action runs while the channel's change is in memory
- **THEN** the in-memory change is used and the persisted state is not read

#### Scenario: Persisted state of another repository

- **GIVEN** two repositories each have a branch with the same name, and only one has a persisted change
- **WHEN** the other repository's code channel resolves its change
- **THEN** nothing is restored and the channel has no change

#### Scenario: A tester run does not hold the branch

- **GIVEN** a tester run of the channel's branch holds its own change in memory, and the channel's change is gone from memory
- **WHEN** a dev+ user clicks Continue in the channel
- **THEN** the channel's change is restored from its persisted state

#### Scenario: Branch held by another conversation

- **GIVEN** the channel's branch was adopted into another conversation, whose change is in memory
- **WHEN** a dev+ user posts a change request in the code channel
- **THEN** nothing is restored, no run starts, and the request gets the busy answer

### Requirement: Recovery buttons work in a code channel

In a code channel, the Continue, Start over and Discard buttons and the `/done` confirm button SHALL act on the channel's change resolved from its context, whichever thread of the channel the button was posted in.

#### Scenario: Continue after a channel turn in another thread

- **GIVEN** a failed change in a code channel and a later Clack turn answered in a different thread of that channel
- **WHEN** a dev+ user clicks Continue on the failure message
- **THEN** the change resumes in the channel

#### Scenario: Done with no change left

- **WHEN** a dev+ user confirms `/done` in a code channel whose change is no longer in memory or persisted
- **THEN** the channel archives as done

### Requirement: Origin-thread requests start work in an open code channel

When an accepted change targets a branch whose code channel is open, the request SHALL be handled exactly like a request posted in that channel, so it reaches a live run, starts an update or Continue run, or starts a fresh run. The origin thread SHALL NOT also run the change.

#### Scenario: Re-proposed change after a failure

- **GIVEN** a branch whose code channel is open and whose change failed before it started
- **WHEN** a dev+ user accepts the same change again from the origin thread
- **THEN** a run starts in the code channel with the request, and the origin thread does not run it

### Requirement: Code channel reply gate

With `codeChannels.attention` at `"high"` or `"medium"`, a human message in a code channel that does not @mention Clack SHALL become a turn only when a pre-analysis classifier judges it meant for Clack. A message that @mentions Clack, and every message with `attention: "always"`, SHALL become a turn without the classifier. A skipped message SHALL get no reply.

#### Scenario: Message to a colleague

- **WHEN** the change's requester posts "@colleague I think this is a more general navigation issue, can you take a look?" without mentioning Clack
- **THEN** the classifier returns skip and Clack posts nothing

#### Scenario: Status note between people

- **WHEN** a user posts "I asked for a test run, the video should be coming soon" and another replies "ok, I'll check it after the release"
- **THEN** neither message becomes a turn

#### Scenario: Question about the change

- **WHEN** a user posts "why does the search lose focus after three letters?" without mentioning Clack
- **THEN** the classifier returns respond and the message becomes a turn

#### Scenario: Change request without a mention

- **WHEN** a developer posts "also handle the empty case" without mentioning Clack at the default `"medium"` attention
- **THEN** the classifier returns respond, and the turn forwards the request to the worker as any change request is forwarded

#### Scenario: Explicit mention bypasses the gate

- **WHEN** a user posts "<@Clack> what's left on this branch?"
- **THEN** no classifier call is made and the message becomes a turn

#### Scenario: Gate turned off

- **WHEN** `codeChannels.attention` is `"always"` and a user posts any message
- **THEN** no classifier call is made and the message becomes a turn

### Requirement: Reply gate lean follows the attention level

The classifier SHALL lean by `codeChannels.attention`: at `"medium"` it responds to a message plausibly relevant to the change or to Clack's last answer and skips cross-talk between people and contentless noise; at `"high"` it responds to nearly everything and skips only unmistakable side-talk. At both levels a message aimed at another person SHALL count as side-talk, whoever wrote it, including the change's requester.

#### Scenario: Requester talks to a colleague at medium

- **WHEN** `attention` is `"medium"` and the change's requester posts a message addressed to a colleague
- **THEN** the classifier returns skip

#### Scenario: Plausibly relevant message at medium

- **WHEN** `attention` is `"medium"` and a user posts "does this also cover the tablet layout?" without mentioning Clack
- **THEN** the classifier returns respond

#### Scenario: Side-talk at high

- **WHEN** `attention` is `"high"` and a user posts "@colleague lunch?"
- **THEN** the classifier returns skip

#### Scenario: Ambiguous follow-up at high

- **WHEN** `attention` is `"high"` and a user posts "hm, still odd" right after Clack's answer
- **THEN** the classifier returns respond

### Requirement: Reply gate during a live answer

When Clack is already answering in the message's thread, the gate SHALL ask the classifier whether to append the message to the live answer or skip it. An append verdict SHALL deliver the message as a live-run message is delivered today: into the run for its requester, as a queued turn for anyone else.

#### Scenario: Follow-up while Clack answers

- **WHEN** Clack is answering a user's question and the same user adds "also check the mobile layout"
- **THEN** the classifier returns append and the message joins the live answer

#### Scenario: Side remark while Clack answers

- **WHEN** Clack is answering and another user posts "lunch in 5?"
- **THEN** the classifier returns skip and the live answer is not changed

### Requirement: Reply gate fails open

When the classifier call fails (error, no result, unsuccessful turn), the message SHALL become a turn, and the failure SHALL be logged at warn level.

#### Scenario: Classifier error

- **WHEN** the classifier call throws
- **THEN** the message becomes a turn and a warning is logged

#### Scenario: Classifier returns no result

- **WHEN** the classifier call ends without a result
- **THEN** the message becomes a turn and a warning is logged

#### Scenario: Classifier turn unsuccessful

- **WHEN** the classifier's turn ends unsuccessfully
- **THEN** the message becomes a turn and a warning is logged

### Requirement: Reply gate shows work and records its verdict

While the classifier runs, the thread's working indicator SHALL show. A turn started by a classifier verdict SHALL carry that verdict (`respond`, `active-run-append`, or `failed-open`) on the turn's persisted record. Every verdict SHALL be logged with the channel and message link.

#### Scenario: Verdict on the persisted turn

- **WHEN** a message becomes a turn on a respond verdict
- **THEN** the session's assistant message for that turn records `preAnalysis: "respond"`

#### Scenario: Skip verdict logged

- **WHEN** the classifier returns skip for a message
- **THEN** the verdict is logged with the channel and message link, and no turn is persisted

#### Scenario: Indicator during classification

- **WHEN** the classifier is running for a message
- **THEN** the thread shows Clack's working indicator until the verdict, and through the turn when one runs

### Requirement: Readable plan

Every instruction for writing a code channel's plan (proposing, opening a channel, the worker's rewrite) SHALL tell Claude to write it for someone who was not in the original conversation: a plain-language summary first, naming who asked and linking the original conversation, then what will change, then a technical section for the worker. They SHALL tell Claude to use links and never to put a code block inside a list item. A plugin requester SHALL be named in plain text.

#### Scenario: Proposing a change with a plan

- **WHEN** Claude stages a change with a plan
- **THEN** the plan argument's instructions describe the summary, the requester mention, the link to the original conversation, the list of what will change and the technical section, in that order

#### Scenario: Worker rewrites the plan

- **WHEN** the worker rewrites the plan canvas
- **THEN** the rewrite tool's instructions describe the same structure, so the summary and links stay in the rewritten plan

#### Scenario: Plugin-initiated change

- **GIVEN** a plugin, not a person, staged the change with no origin conversation
- **WHEN** Claude writes the plan
- **THEN** the instructions tell Claude to name the plugin in plain text, never as a `<@…>` mention, and to omit the conversation link rather than invent one

### Requirement: Canvas-safe plan writes

Before the plan is written to its canvas, on creation and on every rewrite, the system SHALL move each fenced code block found inside a list item out of the list, keeping the code and its language tag. Markdown with no code block inside a list item SHALL be written unchanged.

#### Scenario: Plan with code inside a list item

- **WHEN** a plan lists steps and one step contains a fenced code block
- **THEN** the canvas is created, and the code block appears right after that step, outside the list

#### Scenario: Rewrite with code inside a list item

- **WHEN** the worker rewrites the plan with a fenced code block inside a list item
- **THEN** the canvas update succeeds with the code block outside the list

#### Scenario: Plan without code in lists

- **WHEN** a plan has no fenced code block inside a list item
- **THEN** the canvas receives the markdown exactly as written

### Requirement: Progress tool reads the current plan

Clack's code-channel progress tool SHALL return the plan canvas's current content with its unresolved comments. When the channel has no plan canvas, it SHALL return no plan and no comments. When reading the canvas fails, it SHALL say the plan is unavailable and why.

#### Scenario: Plan rewritten by the worker

- **GIVEN** the worker rewrote the plan canvas after the channel opened
- **WHEN** a channel turn calls the progress tool
- **THEN** the result carries the rewritten plan

#### Scenario: Channel without a plan canvas

- **WHEN** a channel turn calls the progress tool in a channel whose change had no plan
- **THEN** the result carries no plan and no comments

#### Scenario: Canvas read fails

- **WHEN** reading the plan canvas fails
- **THEN** the result says the plan and its comments are unavailable, with the error
