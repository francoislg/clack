## ADDED Requirements

### Requirement: One permissive schema validates persisted sessions

Every reader of a persisted session's `context.json` SHALL validate it through one permissive zod schema, which SHALL accept all on-disk session formats and keep unknown keys. A file without a `trigger` SHALL load through legacy synthesis. A reader SHALL NOT throw on a file the schema rejects.

#### Scenario: Current-format session loads unchanged

- **WHEN** a session file with `trigger` and `messages` is loaded
- **THEN** the session has the file's values, including keys the schema does not name

#### Scenario: Pre-unified session still loads through synthesis

- **WHEN** a session file with `originalQuestion` and no `trigger` is loaded
- **THEN** the schema accepts it and the session has the `trigger` and `messages` that `synthesizeMessagesFromLegacy` produces

#### Scenario: Rejected file stays in place

- **GIVEN** a session file with valid JSON that lacks a required field
- **WHEN** `getSession` reads it
- **THEN** a warning is logged, the load returns no session and the file is not renamed or removed

#### Scenario: Invalid JSON is quarantined

- **GIVEN** a session file that is not valid JSON
- **WHEN** `getSession` reads it
- **THEN** an error is logged, the file is renamed to `context.json.corrupt-<timestamp>` and the load returns no session

#### Scenario: Query tools and stats skip a bad file

- **GIVEN** a session file the schema rejects, or one that is not valid JSON
- **WHEN** `findRecentInteractions`, `findSessionTranscript` or the conversation-stats scan reads it
- **THEN** that reader treats the session as absent, the file is not renamed or removed and no exception propagates

#### Scenario: Schema ships only after a clean production read

- **GIVEN** a read-only run of the compiled schema over every session file on the VM
- **WHEN** that run reports any mismatch
- **THEN** the schema is loosened and the run repeated, and the change does not deploy while a mismatch exists
