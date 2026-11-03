# Secret Redaction

## Purpose

Prevent credential values from leaking into logs, persisted data, Slack messages, and error reports through comprehensive redaction of known secrets.

## Requirements

### Requirement: Known-credential registry

The system SHALL keep an in-memory registry of credential values from the credentials directory, the Slack credentials, and minted GitHub installation tokens, and SHALL export `registerSecret` for other components to add runtime credentials. Values shorter than 8 characters SHALL be ignored. The registry SHALL only grow for the life of the process and SHALL never be persisted or logged.

#### Scenario: Registered credential sources

- **WHEN** the registry is populated
- **THEN** it holds every value loaded from the credentials `.env` (refreshed on hot reload), and the full content of every other file in the credentials directory's `auth/` folder plus a PEM's base64 body and any embedded `private_key` value
- **AND** it holds the Slack bot token, app token and signing secret, and each GitHub installation token when minted

#### Scenario: Multi-line value registered in both forms

- **WHEN** a multi-line value is registered
- **THEN** it is registered both raw and JSON-escaped

#### Scenario: Hot-reloaded value

- **WHEN** the credentials `.env` gains a value and the watcher reloads it
- **THEN** later scrubs replace that value

#### Scenario: Rotated-out value

- **WHEN** a value is removed from the credentials `.env` and the watcher reloads
- **THEN** text containing the old value is still scrubbed (a value removed from the `.env` stays registered)

#### Scenario: Private key inside a serialized tool call

- **WHEN** a tool result contains the GitHub App private key in JSON-escaped form
- **THEN** the persisted tool call shows `[redacted]` in its place

### Requirement: Credential values scrubbed before persistence, logging and Slack display

`scrub(text)` SHALL replace every exact occurrence of a registered value with `[redacted]`, and only exact occurrences, at every site where a run's output is posted, persisted, or logged. At every site it SHALL run on the complete text before any truncation, and streamed sources SHALL be scrubbed on assembled text (stderr per complete line), never per chunk.

#### Scenario: Scrub sites

- **WHEN** a run produces output
- **THEN** `scrub` is applied to the text and blocks of every message Clack posts from the run (`submit_response` and its additional messages and thread replies, `post_to`, `upload_file` content)
- **AND** it is applied to captured tool-call args and results, conversation-trace entries, error-report files, error DM text and attachments, task-card details, MCP diagnose output and Claude stderr logs

#### Scenario: MCP error echoes a token on a task card

- **WHEN** an external MCP tool fails with an error containing a registered token
- **THEN** the task card and the persisted tool call show `[redacted]` in its place

#### Scenario: Credential in Claude's answer

- **WHEN** Claude's `submit_response` text contains a registered value
- **THEN** the posted Slack message shows `[redacted]` in its place

#### Scenario: Token straddling the truncation point

- **WHEN** a tool error places a registered token across the 100-character cut
- **THEN** the shown text contains no part of the token

#### Scenario: Token split across stderr chunks

- **WHEN** a registered token arrives in two stderr chunks of one line
- **THEN** the logged line shows `[redacted]`

#### Scenario: Short and partial strings

- **WHEN** text contains a 6-character registered value, or only the first half of a registered token
- **THEN** neither is replaced

### Requirement: Per-tool declared redaction

A tool definition SHALL be able to declare redacted args and a redacted result; captured calls SHALL store `[redacted]` for each declared field regardless of content. `admin_set_env` SHALL declare `value`, `admin_write_file` SHALL declare `content`, and `admin_read_file` SHALL declare its result.

#### Scenario: Admin sets an env value

- **WHEN** an admin session calls `admin_set_env`
- **THEN** the persisted tool call stores `value: "[redacted]"`

#### Scenario: Admin writes a config file

- **WHEN** an admin session calls `admin_write_file`
- **THEN** the persisted tool call stores `content: "[redacted]"`

#### Scenario: Admin reads a config file

- **WHEN** an admin session calls `admin_read_file`
- **THEN** the persisted tool call stores its result as `[redacted]`

### Requirement: Worker text leaving the process is scrubbed

Text a worker or tester tool sends out of the process on Claude's behalf SHALL be scrubbed of known credential values first: `report_status` messages, `ensure_pr` titles and bodies, and review or comment text the worker tools post.

#### Scenario: Status message quoting a token

- **WHEN** a worker calls `report_status` with a message containing a registered credential value
- **THEN** the Slack message shows `[redacted]` in its place

#### Scenario: PR body quoting a token

- **WHEN** a worker calls `ensure_pr` with a body containing a registered credential value
- **THEN** the PR created on GitHub carries `[redacted]` in its place
