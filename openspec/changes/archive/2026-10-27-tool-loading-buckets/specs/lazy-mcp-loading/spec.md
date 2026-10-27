# Spec Delta

## ADDED Requirements

### Requirement: attach_integration Resolves Tool Groups

`attach_integration` SHALL resolve a core or plugin on-demand group by its public name (`clack:<group>`, `<plugin>:<group>`) and attach it through the same liveness, idempotence and persistence rules as a registry server. It SHALL refuse a cron-only group and a bare plugin name with a non-retryable failure result that names the attachable groups of that owner.

#### Scenario: Core group attaches like a server

- **WHEN** Claude calls `attach_integration("clack:auto-respond")` as an admin
- **THEN** the group's tools become available in the same turn
- **AND** `clack:auto-respond` is recorded on `session.attachedIntegrations`

#### Scenario: Bare plugin name

- **WHEN** Claude calls `attach_integration("trivia")`
- **THEN** the result is a non-retryable failure listing `trivia:play` and `trivia:management` as the groups it can attach

#### Scenario: A group the caller's gates leave empty

- **WHEN** a `member` turn calls `attach_integration("clack:admin")`, where every tool requires `admin`
- **THEN** the result is a non-retryable failure saying the group has no tools available to this requester
- **AND** nothing is recorded on `session.attachedIntegrations`

### Requirement: Plugin Topic Follows Its Groups

When `attach_integration` loads a plugin group, the result SHALL carry the plugin topic's instructions along with the group's own, unless the plugin topic is already active for the session. The plugin topic SHALL then stay active for the session, including on resume.

#### Scenario: First group of a plugin

- **WHEN** Claude attaches `trivia:play` in a session where no trivia group is loaded
- **THEN** the result carries the `trivia` topic instructions and the `trivia:play` instructions

#### Scenario: Second group of the same plugin

- **WHEN** Claude then attaches `trivia:management`
- **THEN** the result carries only the `trivia:management` instructions

## MODIFIED Requirements

### Requirement: Integrations Catalog in System Prompt

The system SHALL inject a compact catalog of available integrations into the system prompt on every query-mode turn. The catalog SHALL include each non-always-on registry entry and each on-demand core or plugin group with its description, except a connection-bound server the turn cannot attach (see `connection-mcp-servers`) and a group none of whose tools the turn's role, config and connection gates allow. The core inline server, plugin inline servers, cron-only groups and bare plugin topics SHALL NOT appear in the catalog.

#### Scenario: Catalog includes non-always-on entries with descriptions

- **GIVEN** the registry has `clack` and `github` as always-on and `metabase`, `monday`, `sentry` as non-always-on
- **WHEN** the system prompt is built for any query-mode turn
- **THEN** the prompt contains a section listing `metabase`, `monday`, `sentry` with their descriptions
- **AND** `clack` and `github` are NOT listed (clack is internal; github is always-on and its tools are already available)
- **AND** the catalog is ordered alphabetically by integration name

#### Scenario: Catalog lists groups the role can use

- **GIVEN** core group `clack:admin` holds only admin tools and `clack:scheduling` holds member tools
- **WHEN** the system prompt is built for a `member` turn
- **THEN** `clack:scheduling` is listed with its description
- **AND** `clack:admin` is not

#### Scenario: Connection-gated group hidden without a usable grant

- **GIVEN** every tool in `google:calendar` requires the `google:calendar` connection feature and the turn's requester has no usable grant for it
- **WHEN** the system prompt is built
- **THEN** `google:calendar` is not listed in the catalog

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
