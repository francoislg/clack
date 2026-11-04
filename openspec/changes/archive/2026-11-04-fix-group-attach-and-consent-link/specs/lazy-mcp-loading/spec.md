# Spec Delta

## ADDED Requirements

### Requirement: A Tool Group Keeps One Server Key

A core or plugin on-demand group SHALL be sent to the SDK under its server name (`clack_<group>`, `<plugin>_<group>`) whether it loads at session start or attaches through `attach_integration`. `attach_integration` SHALL resolve the group's public name to that key for registration, status reads, the server set it sends, and the SDK's errors; failure results keep the public name. A group loaded at session start SHALL count as registered and SHALL NOT be sent under another key.

#### Scenario: Resumed group already loaded at session start

- **GIVEN** `session.attachedIntegrations` contains `"acme:calendar"`, and the resumed turn loads that group at session start under `acme_calendar`
- **AND** the SDK reports `acme_calendar` as `connected`
- **WHEN** Claude calls `attach_integration("acme:calendar")`
- **THEN** no `setMcpServers` or reconnect call is made, and the result is a success
- **AND** no server keyed `acme:calendar` is ever sent to the SDK

#### Scenario: Group attached mid-turn

- **GIVEN** a fresh session in which `acme:calendar` is not loaded
- **WHEN** Claude calls `attach_integration("acme:calendar")`
- **THEN** the server set sent through `setMcpServers` holds the group under `acme_calendar`
- **AND** `acme:calendar` is recorded on `session.attachedIntegrations`

#### Scenario: Group attach that the SDK rejects

- **GIVEN** a fresh session in which `acme:calendar` is not loaded
- **WHEN** Claude calls `attach_integration("acme:calendar")` and `setMcpServers` reports an error for `acme_calendar`
- **THEN** the failure result names `acme:calendar` and carries that error

## MODIFIED Requirements

### Requirement: attach_integration Idempotence and Status-Based Recovery

The `attach_integration` tool SHALL be idempotent against both the dynamically-attached set AND the session-start baseline, judged by live status: when the requested server is registered and the SDK reports it `connected`, the tool SHALL make no `setMcpServers` or reconnect call and return a short success message. When a registered server is not `connected`, the tool SHALL attempt recovery according to its status.

#### Scenario: Connected server success messages

- **WHEN** the requested registered server is `connected`
- **THEN** the short success message is the always-loaded message for a baseline server, and the already-attached message for a dynamic one

#### Scenario: failed status is reconnected

- **WHEN** a registered external server's status is `failed`
- **THEN** the tool calls the SDK's `reconnectMcpServer(name)`
- **AND** re-sending an unchanged config through `setMcpServers` is NOT used as the retry

#### Scenario: failed in-process server fails without retry

- **WHEN** a registered in-process server's (a core or plugin tool group's) status is `failed`
- **THEN** the tool makes no reconnect or `setMcpServers` call
- **AND** it fails with the server's status and error, and marks the failure not retryable

#### Scenario: pending status is settled

- **WHEN** a registered server's status is `pending`
- **THEN** the tool re-reads the status at a fixed interval for a bounded time (about 5 seconds) and treats a server still `pending` afterwards as a retryable failure
- **AND** a server that settles into another status is handled as that status (a server that settles `failed` is handled as a `failed` server of its kind)

#### Scenario: needs-auth or disabled fails without retry

- **WHEN** a registered server's status is `needs-auth` or `disabled`
- **THEN** the tool fails without a retry and marks the failure not retryable

### Requirement: attach_integration Failure Result

A failure result from `attach_integration` SHALL name the server's status and the SDK's error text, and SHALL state whether calling `attach_integration` again may help (retryable: `failed` external server including connect timeouts, still `pending`, a `setMcpServers` error for the name, a thrown reconnect) or will not help (`needs-auth`, `disabled`, a `failed` in-process server).

#### Scenario: Non-retryable failure tells Claude to stop

- **WHEN** the failure will not help on retry (`needs-auth`, `disabled`, a `failed` in-process server)
- **THEN** Claude is told to stop using the integration and tell the user it is unavailable

### Requirement: Recovery of a Pre-Attached Server

A pre-attached server the session lacks or that is not `connected` SHALL be recovered by the `attach_integration` Tool requirement's liveness rules. A recovery that ends `connected` SHALL return the tools-registered note without the topic instructions; any other end SHALL return the failure result with its status and retry guidance.

#### Scenario: Recovery path by state

- **WHEN** a pre-attached server is recovered through `attach_integration`
- **THEN** a server whose pre-load failed is loaded once and attached through `setMcpServers`, a registered external server reported `failed` is reconnected through `reconnectMcpServer`, and a registered in-process server reported `failed` fails without retry
- **AND** `pending`, `needs-auth`, `disabled`, and the status-read fallback behave as in the `attach_integration` Tool requirement

#### Scenario: Config load that throws during recovery

- **WHEN** a config load throws during recovery
- **THEN** it is reported as a failed attach, with the statement that retrying may help
