# mcp-access-control Specification

## Purpose

Lets an operator set the minimum role a turn needs to use an MCP server. Below it, the server behaves for that turn as if it were never configured.

## Requirements

### Requirement: Per-Server Minimum Role

An entry in `config.mcpServers` SHALL accept an optional `minRole` of `member`, `dev`, `admin` or `owner`, validated fail-fast at boot. An entry without `minRole` SHALL be available to every role. An entry whose name contains `:` or is the built-in `response-rendering` topic SHALL fail validation when it sets `minRole`.

#### Scenario: Valid minRole kept

- **WHEN** `config.json` declares `"prod-db": { "alwaysLoad": false, "description": "…", "minRole": "admin" }`
- **THEN** boot succeeds and the parsed entry carries `minRole: "admin"`

#### Scenario: Invalid minRole rejected

- **WHEN** an entry declares `"minRole": "superadmin"` or `"minRole": "system"`
- **THEN** config validation fails with an error naming the server and the valid values

#### Scenario: minRole on an internal name rejected

- **WHEN** an entry named `clack:admin`, `trivia:play` or `response-rendering` declares `minRole`
- **THEN** config validation fails with an error naming the entry

#### Scenario: Config without minRole is unchanged

- **GIVEN** no registry entry declares `minRole`
- **WHEN** a turn is prepared at any role
- **THEN** the turn's registry equals the resolved registry

### Requirement: Role Checked on Every Turn

Each query-mode turn SHALL compare the role it resolved for its tools with each entry's `minRole`, and SHALL hide a server when that role does not meet it. `system` SHALL meet every `minRole`.

#### Scenario: Interactive turn below and at the minimum

- **GIVEN** `prod-db` has `minRole: "admin"`
- **WHEN** a `dev` requester's turn is prepared
- **THEN** `prod-db` is hidden
- **WHEN** an `admin` or `owner` requester's turn is prepared
- **THEN** `prod-db` is available

#### Scenario: Role follows the requester in a shared thread

- **GIVEN** `prod-db` has `minRole: "admin"`
- **AND** an `admin` turn attached `prod-db` in a thread
- **WHEN** a `member` replies in that thread
- **THEN** `prod-db` is hidden for the member's turn

#### Scenario: User's scheduled job

- **GIVEN** `prod-db` has `minRole: "admin"`
- **WHEN** a job created by a `member` fires
- **THEN** `prod-db` is hidden for that run
- **WHEN** an `admin` runs that job now
- **THEN** `prod-db` is available for that run

#### Scenario: Plugin turn

- **GIVEN** `prod-db` has `minRole: "admin"`
- **WHEN** a plugin turn with capped role `dev` is prepared
- **THEN** `prod-db` is hidden

#### Scenario: System job

- **GIVEN** `prod-db` has `minRole: "admin"`
- **WHEN** a core system job with role `system` fires
- **THEN** `prod-db` is available

### Requirement: Hidden Server Behaves as Nonexistent

For a turn it is hidden from, a server SHALL NOT load by any path and SHALL be indistinguishable from a server that was never configured. No result or message of that turn SHALL state that the server is restricted.

#### Scenario: Attach returns the unknown-integration error

- **GIVEN** `prod-db` is hidden from the turn
- **WHEN** Claude calls `attach_integration({ name: "prod-db" })`
- **THEN** the result has the same form as for a never-configured name, `Unknown integration: prod-db. Available integrations: <list>.`
- **AND** `<list>` does not contain `prod-db`
- **AND** `setMcpServers` is not called and nothing is recorded on the session

#### Scenario: alwaysLoad does not override

- **GIVEN** `prod-db` has `alwaysLoad: true` and is hidden from the turn
- **WHEN** the turn starts
- **THEN** the SDK's `mcpServers` option does not contain `prod-db`

#### Scenario: Pre-attached topic with the same name

- **GIVEN** a job's `attachedTopics` includes `prod-db`, which is hidden from the run
- **WHEN** the run starts
- **THEN** the server does not load and the system prompt has none of its topic instructions
- **AND** `attach_integration({ name: "prod-db" })` returns the unknown-integration error

#### Scenario: Connection-bound server

- **GIVEN** connection-bound `acme` has `minRole: "admin"` and a `member` requester has a usable grant for its feature
- **WHEN** Claude calls `attach_integration({ name: "acme" })`
- **THEN** the result is the unknown-integration error and no token is requested

#### Scenario: Home tab modal

- **GIVEN** `prod-db` has `minRole: "admin"`
- **WHEN** a `member` opens the Home tab's MCP modal
- **THEN** `prod-db` is not listed
- **WHEN** an `admin` opens it
- **THEN** `prod-db` is listed

#### Scenario: Startup baseline measured per tier

- **GIVEN** `prod-db` has `alwaysLoad: true` and `minRole: "admin"`
- **WHEN** the startup smoke test runs
- **THEN** the `dev` measurement excludes `prod-db` and the `admin` measurement includes it

### Requirement: Hiding Never Changes Persisted State

Hiding a server SHALL NOT modify `session.attachedIntegrations` or a private conversation's attached servers. A later turn at a sufficient role SHALL have the attachment as if no lower-role turn had run.

#### Scenario: Attachment survives a lower-role turn

- **GIVEN** `prod-db` has `minRole: "admin"`
- **AND** `session.attachedIntegrations` contains `prod-db`, attached by an `admin`
- **WHEN** a `member` turn resumes the session
- **THEN** `session.attachedIntegrations` still contains `prod-db`
- **WHEN** an `admin` turn then resumes the session
- **THEN** `prod-db` is loaded for that turn

### Requirement: Documented Limit of the Guarantee

The minimum role SHALL limit who can use a server, and the documentation SHALL state that it is not a data boundary: content from an earlier permitted turn stays in the thread and in the resumed conversation, and a later turn can see it.

#### Scenario: Earlier output in a shared thread

- **GIVEN** an `admin` turn posted output from `prod-db` in a thread
- **WHEN** a `member` asks about that output in the same thread
- **THEN** the member's turn can use the earlier content
- **AND** it cannot call `prod-db`
