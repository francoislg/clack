## MODIFIED Requirements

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
