## RENAMED Requirements

- FROM: `### Requirement: Every human message is a turn for Clack`
- TO: `### Requirement: Human messages in a code channel reach Clack`

## MODIFIED Requirements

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

## ADDED Requirements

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
