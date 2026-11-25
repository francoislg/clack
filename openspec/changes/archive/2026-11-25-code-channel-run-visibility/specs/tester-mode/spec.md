# Spec Delta

## ADDED Requirements

### Requirement: Tester runs keep their own record

Each tester run SHALL save its own record under its branch's session folder, holding its session id, its SDK session id, who asked, its focus, its status, its start and end times, its delivered clips (title and permalink) and its result, plus a log of its own. A tester run SHALL NOT overwrite or remove the saved state or log of the change on the same branch. A record SHALL be findable from the permalink of one of its clips or of its start message.

#### Scenario: Recording saved

- **WHEN** a recording ends in a code channel
- **THEN** a record of that run exists with its SDK session id, its clips and its result, and the change's saved state is unchanged

#### Scenario: Thread tester run saved

- **WHEN** a tester run started from a thread ends
- **THEN** it has its own record and log, apart from any change on the same branch

#### Scenario: Found from a clip

- **WHEN** an operator fetches a session by a clip's permalink
- **THEN** the fetch returns that tester run's record, its log and its SDK transcript

#### Scenario: Found from the start message

- **WHEN** an operator fetches a session by a recording's start-message permalink, and the run delivered no clip
- **THEN** the fetch returns that tester run's record, its log and its SDK transcript

#### Scenario: Run cut off by a restart

- **WHEN** the process stops while a tester run is in progress
- **THEN** its record keeps the last status written before the stop, and the record is still readable
