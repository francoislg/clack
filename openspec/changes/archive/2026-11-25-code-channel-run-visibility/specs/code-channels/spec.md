# Spec Delta

## MODIFIED Requirements

### Requirement: Every human message is a turn for Clack

Each human message in a recorded code channel, top-level or threaded, SHALL be a turn for Clack without an @mention, with the channel's change as its context. A threaded message's turn SHALL also carry the thread's parent message: its text and the titles of its files. Bot messages (Clack's included), system messages and the origin-context message Slack posts at creation SHALL be ignored, even when they mention Clack. A message in a code channel that is not recorded SHALL be ignored.

#### Scenario: Message without a mention

- **WHEN** a user posts in a code channel without mentioning Clack
- **THEN** Clack takes the message as a turn about that channel's change

#### Scenario: Reply under a recording clip

- **WHEN** a user replies "the button overlaps the header here" in the thread of a recording clip
- **THEN** Clack's turn includes the clip's description and title, so the reply is understood as feedback on that clip

#### Scenario: Thread parent cannot be read

- **WHEN** the thread's parent message cannot be fetched
- **THEN** the reply is still a turn, without the parent's context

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

## REMOVED Requirements

### Requirement: Interactive plan steps

**Reason**: The steps view is built once from the plan and carries no step state, so it shows "Do next" and "Skip" on finished and outdated steps. It returns only with a design that tracks each step's state.

**Migration**: New code channels get no plan-steps view, and the plan canvas remains. Channels already open keep their existing view, and its buttons still forward to the worker until the channel archives.
