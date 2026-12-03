## MODIFIED Requirements

### Requirement: What a helper can do

For their channel only, a helper SHALL be able to forward work to the worker, rebase, read reviews, record, start plan steps, and ask for a merge or close, under the same rules as a dev+ user. Forwarding work SHALL also work from outside the channel, through `forward_to_code_channel`. A helper SHALL NOT be able to confirm a merge or close, run `/done`, use recovery buttons, or manage helpers. For any other channel, a helper SHALL have only their own role's access.

#### Scenario: Helper forwards a request

- **WHEN** a helper posts "make the button blue" in their code channel
- **THEN** Clack forwards the request to the channel's worker, as it would for a dev

#### Scenario: Helper forwards from outside their channel

- **WHEN** a helper asks Clack in a DM to send "make the button blue" to their code channel
- **THEN** Clack forwards the request to that channel's worker through `forward_to_code_channel`, as it would for a dev

#### Scenario: Helper asks to merge

- **WHEN** a helper runs `/merge` in their code channel
- **THEN** Clack posts the confirm button, and the merge runs only when a dev+ user clicks it

#### Scenario: Helper forwards a merge request

- **WHEN** a helper forwards "merge the PR" to the worker
- **THEN** the worker run that starts cannot merge or close the PR, and the PR stays open

#### Scenario: Helper clicks the merge confirm

- **WHEN** a helper clicks a merge confirm button
- **THEN** they get a private refusal and nothing is merged

#### Scenario: Helper runs /done

- **WHEN** a helper runs `/done`
- **THEN** they get a private refusal and the channel stays open

#### Scenario: Helper in another code channel

- **WHEN** a helper of one code channel asks for a change in another code channel where they are not a helper
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

#### Scenario: Helper targets another channel from outside

- **WHEN** a helper of one code channel calls `forward_to_code_channel` on a channel where they are not a helper
- **THEN** that channel is reported as refused and nothing is forwarded to it
