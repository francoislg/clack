## MODIFIED Requirements

### Requirement: Always-On Subset at Session Start

The system SHALL attach at the start of a new SDK session only the `alwaysLoad: true` MCP servers plus the servers named by the session's pre-attached topics (see "Pre-Attached Topic Servers at Session Start"), excluding servers hidden from the turn (see `mcp-access-control`). Every other non-always-on server SHALL NOT be attached until `attach_integration` is called.

#### Scenario: New session attaches only always-on servers

- **GIVEN** the registry has `clack` and `github` as `alwaysLoad: true` and 7 other servers as `alwaysLoad: false`
- **AND** the session has no pre-attached topic naming any of those 7 servers
- **WHEN** a new query session starts (reactions, mentions, DM, autoRespond, or scheduled)
- **THEN** the SDK's `mcpServers` option contains only `clack` and `github`
- **AND** none of the other 7 servers' tool schemas appear in the session's initial context

#### Scenario: Always-on server hidden from the turn

- **GIVEN** `prod-db` has `alwaysLoad: true` and `minRole: "admin"`
- **WHEN** a new query session starts for a `member` requester
- **THEN** the SDK's `mcpServers` option does not contain `prod-db`

#### Scenario: Baseline token cost measurement

- **GIVEN** a reference query of the category "codebase question requiring no external MCP" (captured against the pre-change implementation, recorded in `openspec/changes/add-lazy-mcp-loading/` for reference)
- **WHEN** the same query runs against the post-change implementation (always-on subset only; no `attach_integration` calls)
- **THEN** the initial turn's `cache_creation_input_tokens` is at least 50% lower than the recorded pre-change value
- **AND** both values are documented in the change folder so reviewers can audit the comparison

### Requirement: Integrations Catalog in System Prompt

The system SHALL inject a compact catalog of available integrations into the system prompt on every query-mode turn. The catalog SHALL list, with its description, each non-always-on registry entry not hidden from the turn and each on-demand core or plugin group the turn can attach. The core inline server, plugin inline servers, cron-only groups and bare plugin topics SHALL NOT appear in the catalog.

#### Scenario: Catalog includes non-always-on entries with descriptions

- **GIVEN** the registry has `clack` and `github` as always-on and `metabase`, `monday`, `sentry` as non-always-on
- **WHEN** the system prompt is built for any query-mode turn
- **THEN** the prompt contains a section listing `metabase`, `monday`, `sentry` with their descriptions
- **AND** `clack` and `github` are NOT listed (clack is internal; github is always-on and its tools are already available)
- **AND** the catalog is ordered alphabetically by integration name

#### Scenario: Server hidden from the turn is not listed

- **GIVEN** `sentry` has `minRole: "admin"`
- **WHEN** the system prompt is built for a `dev` turn
- **THEN** the catalog lists `metabase` and `monday` but not `sentry`

#### Scenario: Catalog lists groups the role can use

- **GIVEN** core group `clack:admin` holds only admin tools and `clack:scheduling` holds member tools
- **WHEN** the system prompt is built for a `member` turn
- **THEN** `clack:scheduling` is listed with its description
- **AND** `clack:admin` is not

#### Scenario: Connection-gated group hidden without a usable grant

- **GIVEN** every tool in `google:calendar` requires the `google:calendar` connection feature and the turn's requester has no usable grant for it
- **WHEN** the system prompt is built
- **THEN** `google:calendar` is not listed in the catalog

#### Scenario: Unattachable connection-bound server hidden

- **GIVEN** a connection-bound server (see `connection-mcp-servers`) whose feature the turn's requester cannot use
- **WHEN** the system prompt is built
- **THEN** the server is not listed in the catalog

#### Scenario: Cron-only groups are never listed

- **GIVEN** trivia registers cron group `rounds`
- **WHEN** the system prompt is built for an owner turn
- **THEN** `trivia:rounds` is not listed

#### Scenario: Catalog omitted when empty

- **GIVEN** every registry entry has `alwaysLoad: true` and no on-demand group is usable by the turn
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

The system SHALL persist the set of attached integrations on the Clack session and re-attach them at the start of each resumed SDK session, except a server hidden from the turn, which SHALL stay persisted and SHALL NOT be available to that turn. Staleness SHALL be judged against the full registry. Connection-bound servers SHALL NOT be persisted on the session; they follow the per-requester attachment rule of `connection-mcp-servers`.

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

#### Scenario: Attachment hidden from the resuming turn

- **GIVEN** `session.attachedIntegrations` contains `"prod-db"` and `prod-db` has `minRole: "admin"`
- **WHEN** a `member` turn resumes the session
- **THEN** `prod-db` is not pre-loaded or seeded as attached
- **AND** `prod-db`'s tools are removed from the run, even if the CLI restored the server, before the first user message is sent
- **AND** `session.attachedIntegrations` is not modified
