# Secret Redaction

## Purpose

Prevent credential values from leaking into logs, persisted data, Slack messages, and error reports through comprehensive redaction of known secrets.

## Requirements

### Requirement: Known-credential registry

The system SHALL keep an in-memory registry of credential values:
- every value loaded from the credentials `.env`, refreshed on hot reload;
- the full content of every other file in the credentials directory's `auth/` folder, plus a PEM's base64 body and any embedded `private_key` value;
- the Slack bot token, app token and signing secret;
- each GitHub installation token when minted.

`registerSecret` SHALL be exported for other components to add runtime credentials.

Multi-line values SHALL be registered both raw and JSON-escaped. Values shorter than 8 characters SHALL be ignored. The registry SHALL only grow for the life of the process: a value removed from the `.env` stays registered. The registry SHALL never be persisted or logged.

#### Scenario: Hot-reloaded value

- **WHEN** the credentials `.env` gains a value and the watcher reloads it
- **THEN** later scrubs replace that value

#### Scenario: Rotated-out value

- **WHEN** a value is removed from the credentials `.env` and the watcher reloads
- **THEN** text containing the old value is still scrubbed

#### Scenario: Private key inside a serialized tool call

- **WHEN** a tool result contains the GitHub App private key in JSON-escaped form
- **THEN** the persisted tool call shows `[redacted]` in its place

### Requirement: Credential values scrubbed before persistence, logging and Slack display

`scrub(text)` SHALL replace every exact occurrence of a registered value with `[redacted]`, and only exact occurrences. It SHALL be applied to the text and blocks of every message Clack posts from a run (`submit_response` and its additional messages and thread replies, `post_to`, `upload_file` content), captured tool-call args and results, conversation-trace entries, error-report files, error DM text and attachments, task-card details, MCP diagnose output and Claude stderr logs. At every site it SHALL run on the complete text before any truncation, and streamed sources SHALL be scrubbed on assembled text (stderr per complete line), never per chunk.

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
