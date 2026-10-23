## MODIFIED Requirements

### Requirement: Integrations Catalog in System Prompt

The system SHALL inject a compact catalog of available integrations into the system prompt on every query-mode turn. The catalog SHALL include each non-always-on registry entry with its `description`, except a connection-bound server the turn cannot attach (see `connection-mcp-servers`). The internal `clack` server SHALL NOT appear in the catalog.

#### Scenario: Catalog includes non-always-on entries with descriptions

- **GIVEN** the registry has `clack` and `github` as always-on and `metabase`, `monday`, `sentry` as non-always-on
- **WHEN** the system prompt is built for any query-mode turn
- **THEN** the prompt contains a section listing `metabase`, `monday`, `sentry` with their descriptions
- **AND** `clack` and `github` are NOT listed (clack is internal; github is always-on and its tools are already available)
- **AND** the catalog is ordered alphabetically by integration name

#### Scenario: Catalog omitted when empty

- **GIVEN** every registry entry has `alwaysLoad: true`
- **WHEN** the system prompt is built
- **THEN** the integrations catalog section is omitted entirely

#### Scenario: Connection-bound server hidden from a turn that cannot attach it

- **GIVEN** `acme` is a connection-bound server and the turn's requester has no usable grant for its feature
- **WHEN** the system prompt is built
- **THEN** `acme` is not listed in the catalog

#### Scenario: Connection-bound server with an invalid target
- **GIVEN** `acme`'s URL host is outside its provider's `apiHosts` and the turn's requester has a usable grant for its feature
- **WHEN** the system prompt is built
- **THEN** `acme` is not listed in the catalog

### Requirement: Persistence of Attached Integrations Across Resume

The system SHALL persist the set of attached integrations on the Clack session and re-attach them at the start of each resumed SDK session. Connection-bound servers SHALL NOT be persisted on the session; they follow the per-requester attachment rule of `connection-mcp-servers`.

#### Scenario: Resume re-attaches previously attached integrations

- **GIVEN** a prior turn in the session called `attach_integration("metabase")` successfully
- **AND** `session.attachedIntegrations` contains `"metabase"`
- **WHEN** the next turn resumes the SDK session
- **THEN** Clack calls `query.setMcpServers(alwaysOn ∪ { metabase })` before streaming the first user message of the resumed turn

#### Scenario: Stale attached integration dropped silently

- **GIVEN** `session.attachedIntegrations` contains `"removed-server"`
- **AND** the registry no longer has an entry for `removed-server`
- **WHEN** the session resumes
- **THEN** `removed-server` is logged as dropped and removed from `session.attachedIntegrations`
- **AND** the session continues normally with the remaining valid attachments

#### Scenario: Connection-bound attach not persisted on the session

- **GIVEN** a granted user's turn called `attach_integration("acme")` for connection-bound `acme`
- **WHEN** the session is persisted
- **THEN** `session.attachedIntegrations` does not contain `"acme"`
