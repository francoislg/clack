# Spec Delta

## ADDED Requirements

### Requirement: clackSession on a claimed spare

`clackSession` SHALL accept a claimed warm spare in place of spawning a CLI process. On a spare it SHALL behave as on a fresh spawn: the same streaming-input stream, the same `onQuery`, `onSessionId` and `onTerminal` callbacks, `sendUpdate`, `stop` and abort through the spare's abort controller. A spare SHALL be accepted only for a run with no `resumeSessionId`.

#### Scenario: Run on a spare reports its session id

- **WHEN** `clackSession()` runs on a claimed spare
- **THEN** `onQuery` receives the spare's live Query before the first prompt is sent
- **AND** `onSessionId` receives the session id from the spare's `init` message

#### Scenario: Stop aborts the spare's process

- **WHEN** a run on a claimed spare is stopped
- **THEN** the spare's abort controller is aborted
- **AND** `onTerminal` fires exactly once

#### Scenario: Spare refused with a resume target

- **WHEN** `clackSession()` is called with both a claimed spare and a `resumeSessionId`
- **THEN** it throws before sending any prompt

### Requirement: Session title

`clackSession` and `clackQuery` SHALL pass a session title to the SDK on every run, so the CLI makes no model call to generate one.

#### Scenario: Fresh run makes no title call

- **WHEN** a fresh `clackSession()` run starts
- **THEN** its SDK options carry a `title`
