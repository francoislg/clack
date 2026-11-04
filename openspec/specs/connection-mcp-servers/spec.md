# connection-mcp-servers Specification

## Purpose
MCP servers bound to a user connection: a remote server declared in `data/mcp.json` without credentials that acts with the requester's own access token, reachable only in that requester's addressed turns.

## Requirements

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

### Requirement: Availability limited to the requester's addressed turns
A connection-bound server SHALL be listed in the integrations catalog and attachable only in an addressed turn whose requester's grant makes its feature usable and whose feature's permissions all allow the turn, or in a scheduled run that may use its feature with the job creator's grant. In any other turn it SHALL be neither listed nor attachable, and `attach_integration` on it SHALL return an error naming why.

#### Scenario: Granted requester asks Clack
- **WHEN** a user whose grant makes `acme-plugin:workspace` usable mentions Clack
- **THEN** the catalog lists `acme` and `attach_integration("acme")` attaches it

#### Scenario: Another user in the same thread
- **WHEN** a user without that grant mentions Clack in the thread where the granted user attached `acme`
- **THEN** `acme` is not listed, not attached, and `attach_integration("acme")` is refused

#### Scenario: Unaddressed turn of the granted user
- **WHEN** an auto-respond rule answers a message of the granted user that did not address Clack
- **THEN** `acme` is not listed and not attached

#### Scenario: Addressed turn without a usable grant
- **WHEN** a user whose grant for the feature is expired mentions Clack
- **THEN** `acme` is not listed and the feature's connect stub is registered

#### Scenario: Scheduled run
- **WHEN** a scheduled job created by the granted user fires and the feature's Where value does not include Scheduled jobs
- **THEN** `acme` is not listed and not attached

#### Scenario: Scheduled run with the Scheduled jobs box
- **WHEN** a scheduled job created by the granted user fires, whoever started the run, and the feature's Where value includes Scheduled jobs
- **THEN** the catalog lists `acme` and `attach_integration("acme")` attaches it with the creator's access token

#### Scenario: Feature denied by a permission
- **WHEN** the granted user mentions Clack in a channel and `acme-plugin:workspace`'s Where value is DMs only
- **THEN** `acme` is not listed, not re-attached for the turn even if the user attached it earlier in the thread, and the feature's stub says it only works in a DM with Clack

### Requirement: Token injected at attach time only
Attaching a connection-bound server SHALL replace `${CLACK_CONNECTION_TOKEN}` with a fresh access token from the grant of the user the turn acts for (the requester, or the job creator in a scheduled run) and attach it through the session's dynamic server set. A connection-bound server SHALL never be part of the session-start server set, nor be always-on or pre-attached.

#### Scenario: Attach sends the requester's token
- **WHEN** `attach_integration("acme")` runs in the granted user's turn
- **THEN** the dynamic server set holds `acme` with `Authorization: Bearer <that user's access token>`

#### Scenario: Registry entry marked always-on
- **WHEN** the registry declares `acme` with `alwaysLoad: true`
- **THEN** `acme` is still absent from the session-start server set and a warning is logged

#### Scenario: Named as a pre-attached topic
- **WHEN** a scheduled job's `attachedTopics` names `acme`
- **THEN** `acme` is absent from the session-start server set and a warning is logged

#### Scenario: Token unavailable
- **WHEN** the access token cannot be obtained (refresh fails)
- **THEN** the attach fails with an error and no server is added

### Requirement: Per-requester attachment
A successful attach SHALL be recorded on the private conversation entry, for the thread, of the user whose token it carries (the requester, or the creator in a scheduled run), never on the session's attached integrations. At the start of each later addressed turn of that user with a usable grant, the server SHALL be re-attached with a fresh token, unless it is hidden from the turn (see `mcp-access-control`). It SHALL NOT be attached in any other turn.

#### Scenario: Requester's next turn
- **WHEN** the granted user replies to Clack in the thread after attaching `acme`
- **THEN** `acme` is attached for that turn with a fresh token, without a new `attach_integration` call

#### Scenario: Session attachments stay clean
- **WHEN** the granted user attaches `acme`
- **THEN** the session's attached integrations do not list `acme`

#### Scenario: Grant expired since the attach
- **WHEN** the granted user's grant expired after they attached `acme` and they mention Clack again
- **THEN** `acme` is not attached and the connect stub is registered

#### Scenario: Second granted user in the same thread
- **WHEN** user A attached `acme`, and user B, with their own usable grant for the feature, mentions Clack in the same thread
- **THEN** B's turn does not attach `acme` until B attaches it, and B's attach carries B's own token, never A's

#### Scenario: Creator follows up on a scheduled run
- **WHEN** a scheduled run of user A's job attached `acme` and A then replies to Clack in the job's thread, where the feature is usable for that turn
- **THEN** `acme` is attached for A's turn with A's fresh token

#### Scenario: Another user follows up on a scheduled run
- **WHEN** a scheduled run of user A's job attached `acme` and user B replies in the job's thread
- **THEN** `acme` is not attached for B's turn

#### Scenario: Requester's role dropped below minRole since the attach
- **GIVEN** `acme` has `minRole: "admin"` and a user attached it while an admin
- **WHEN** that user, now a `member` with a usable grant, mentions Clack in the thread
- **THEN** `acme` is not attached and no token is requested
- **AND** their private conversation entry still records `acme`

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

### Requirement: No connection server outside its requester's addressed turns
A turn SHALL never start with a connection-bound server connected from an earlier turn. When the requester's private conversation records attached connection servers, a turn that resumes it SHALL remove them before the first model call unless the turn re-attaches them with a fresh token.

#### Scenario: Owner's unaddressed turn after an attach
- **WHEN** the owner attached `acme` in an addressed turn, and a later turn by the owner is not addressed to Clack
- **THEN** that turn has no `mcp__acme__*` tools

### Requirement: Attach URL selects the usable children
When a connection-bound server's feature has children, every attach and re-attach SHALL add the feature's declared query parameter to the server URL, listing the turn's usable children comma-separated, unless every child is usable, in which case the parameter SHALL be omitted. The children SHALL be those evaluated at the turn's start, and in-turn token refreshes SHALL keep them.

#### Scenario: Some children usable
- **WHEN** a member's turn can use only `accounts` and `health`
- **THEN** the server is attached at its URL with `?tools=accounts,health`

#### Scenario: Every child usable
- **WHEN** an admin's turn can use every child
- **THEN** the server is attached at its declared URL with no `tools` parameter

#### Scenario: URL already has a query
- **WHEN** the declared URL is `https://mcp.acme.example/mcp?region=eu` and only `users` is usable
- **THEN** the server is attached at `https://mcp.acme.example/mcp?region=eu&tools=users`

#### Scenario: Next turn in another place
- **WHEN** a user attached the server in a DM with every child usable, then mentions Clack in a channel where only `accounts` is usable
- **THEN** the re-attach for the channel turn carries `?tools=accounts`

#### Scenario: Child removed upstream since the last Connect
- **WHEN** a turn's usable children include `licences`, which the server no longer has, and the server refuses the attach
- **THEN** the attach fails with the server's error as any failed attach does, and the next Connect's discovery drops `licences`
