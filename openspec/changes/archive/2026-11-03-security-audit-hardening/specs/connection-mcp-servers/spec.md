## MODIFIED Requirements

### Requirement: Connection-bound server declaration
A remote (`http` or `sse`) `data/mcp.json` entry MAY declare `connection: "<plugin>:<feature>"`. Its headers MAY reference `${CLACK_CONNECTION_TOKEN}`, which SHALL stay literal; any other `${…}` in its url or headers SHALL fail the load, and no environment value SHALL be substituted into it. A malformed `connection` value or `connection` on a stdio entry SHALL fail the `mcp.json` load. The placeholder SHALL be refused in an entry without `connection`.

#### Scenario: Declared server
- **WHEN** `mcp.json` declares `acme` as `{ "type": "http", "url": "https://mcp.acme.example/mcp", "connection": "acme-plugin:workspace", "headers": { "Authorization": "Bearer ${CLACK_CONNECTION_TOKEN}" } }`
- **THEN** the load succeeds and the header keeps the placeholder

#### Scenario: Placeholder without a connection
- **WHEN** an entry without `connection` references `${CLACK_CONNECTION_TOKEN}`
- **THEN** the `mcp.json` load fails naming the entry

#### Scenario: Connection on a stdio entry
- **WHEN** a stdio entry declares `connection`
- **THEN** the `mcp.json` load fails naming the entry

#### Scenario: Malformed connection value
- **WHEN** a remote entry declares `connection: "workspace"` (no `<plugin>:` prefix)
- **THEN** the `mcp.json` load fails naming the entry

#### Scenario: Environment placeholder in a connection entry
- **WHEN** a connection-bound entry's header holds `${GITHUB_TOKEN}`
- **THEN** the `mcp.json` load fails naming the entry and the variable is never read

### Requirement: Connection-bound server target
A connection-bound server SHALL be usable only when its feature is registered and its URL is https, on the default port, with a host in the feature's provider `apiHosts`. Otherwise it SHALL be unavailable in every turn, and the reason SHALL be logged once per load.

#### Scenario: Host outside the provider's apiHosts
- **WHEN** the entry's URL host is not in the provider's `apiHosts`
- **THEN** the server is never attachable and a warning names the entry and host

#### Scenario: Feature not registered
- **WHEN** no plugin registers the entry's feature
- **THEN** the server is never attachable and a warning names the entry and feature

#### Scenario: Non-https URL
- **WHEN** a connection-bound entry declares an `http://` URL
- **THEN** the server is never attachable and a warning names the entry

#### Scenario: Explicit non-default port
- **WHEN** a connection-bound entry declares `https://www.googleapis.com:8443/mcp`
- **THEN** the server is never attachable and a warning names the entry

### Requirement: Token kept fresh during a turn
While a turn runs with a connection-bound server attached, core SHALL re-attach it with a refreshed token before the current token's expiry, and stop doing so when the turn ends. When the refresh finds the grant gone, expired, or the feature no longer usable, core SHALL detach the server for the rest of the turn.

#### Scenario: Turn outlives the token
- **WHEN** a turn is still running one minute before the attached token expires
- **THEN** the server is re-attached with a new token and later calls use it

#### Scenario: Refresh fails mid-turn
- **WHEN** the in-turn refresh fails with a transient error
- **THEN** the server keeps its current token, the failure is logged, and the turn continues

#### Scenario: Turn ends before the refresh
- **WHEN** the turn ends before the refresh is due
- **THEN** no re-attach or token refresh happens afterward

#### Scenario: Disconnected mid-turn
- **WHEN** the requester disconnects, or unticks the server's feature, while a turn has the server attached
- **THEN** the server is detached at once and its tools are gone for the rest of the turn

### Requirement: Privacy of connection-bound server calls
Calls to a connection-bound server's tools SHALL be recorded with `connection: true` and their results as `[redacted]` unless the entry declares `redactResults: false`. Their arguments SHALL never appear on task cards. Its access tokens SHALL be registered for redaction, server status configs SHALL never be logged, and log lines on the attach and refresh paths SHALL be scrubbed.

#### Scenario: Session file after a call
- **WHEN** Claude calls `mcp__acme__get_issue` and the session is persisted
- **THEN** the stored call has `connection: true` and its result is `[redacted]`

#### Scenario: Entry opts out of redaction
- **WHEN** the `mcp.json` entry declares `redactResults: false` and Claude calls one of its tools
- **THEN** the stored call has `connection: true` and its result is kept

#### Scenario: Transcript read by another user
- **WHEN** another user asks for the session transcript
- **THEN** the `mcp__acme__*` calls show only their tool name and timestamp

#### Scenario: Token in logs
- **WHEN** an attach fails and its error is logged
- **THEN** the log line holds no access token

#### Scenario: Task card in a public thread
- **WHEN** the requester's turn calls `mcp__acme__search` with a query in a channel thread
- **THEN** the task card shows the tool without its arguments

## ADDED Requirements

### Requirement: No connection server outside its requester's addressed turns
A turn SHALL never start with a connection-bound server connected from an earlier turn. When the requester's private conversation records attached connection servers, a turn that resumes it SHALL remove them before the first model call unless the turn re-attaches them with a fresh token.

#### Scenario: Owner's unaddressed turn after an attach
- **WHEN** the owner attached `acme` in an addressed turn, and a later turn by the owner is not addressed to Clack
- **THEN** that turn has no `mcp__acme__*` tools
