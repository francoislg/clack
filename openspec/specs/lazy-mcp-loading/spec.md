# lazy-mcp-loading Specification

## Purpose

Lazy-load non-core MCP servers on demand via `attach_integration` tool, reducing baseline token cost and improving session startup speed. Always-on servers (clack, github) are attached at session start; others are attached dynamically when Claude requests them. Includes integration registry, catalog injection, persistence across resume, baseline token visibility, and thinking-indicator feedback.

## Requirements

### Requirement: MCP Server Registry

The system SHALL maintain a Clack-owned registry of MCP servers separately from `data/mcp.json`, stored under `config.mcpServers` in `data/config.json`. Each entry SHALL declare `alwaysLoad: boolean` and `description: string`.

#### Scenario: Unregistered mcp.json server is auto-loaded with a warning

- **GIVEN** `data/mcp.json` declares a server named `metabase`
- **AND** `data/config.json`'s `mcpServers` has no `metabase` entry
- **WHEN** the bot starts up
- **THEN** startup completes successfully
- **AND** a warning is logged at `warn` level identifying `metabase` as unmapped and noting it has been treated as `alwaysLoad: true` in memory
- **AND** the in-memory effective registry includes a synthetic entry `{ alwaysLoad: true, description: "(unmapped — add a description in config.json to enable lazy loading)" }` for `metabase`
- **AND** `metabase` is therefore attached at session start (behavior parity with today's "attach every mcp.json server" default), preserving functionality until the operator fills in a real registry entry

#### Scenario: Registry entry fields validated

- **GIVEN** `data/config.json` has `mcpServers.metabase = { alwaysLoad: true }` (missing `description`)
- **WHEN** the bot loads config
- **THEN** config validation fails with an error identifying the missing `description` field

#### Scenario: Auto-injected GitHub gets default entry

- **GIVEN** `data/config.json`'s `mcpServers` has no `github` entry
- **AND** GitHub MCP auto-injection conditions are met (GitHub App credentials present, binary available)
- **WHEN** the bot starts up
- **THEN** a synthetic registry entry `{ alwaysLoad: true, description: "GitHub MCP — PRs, issues, code search" }` is used for `github`

#### Scenario: Operator override of auto-injected GitHub

- **GIVEN** `data/config.json`'s `mcpServers.github` explicitly declares `{ alwaysLoad: false, description: "Custom" }`
- **WHEN** the bot starts up
- **THEN** the operator's entry wins; `github` is not always-loaded

#### Scenario: Instructions-only integration

- **GIVEN** `data/config.json`'s `mcpServers.scheduling = { alwaysLoad: false, description: "Scheduled messages" }`
- **AND** `data/mcp.json` has no `scheduling` entry
- **WHEN** the bot loads
- **THEN** validation passes (registry entries without a matching `mcp.json` server are valid — they represent instructions-only topics)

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

### Requirement: `attach_integration` Tool

The system SHALL expose an internal tool `attach_integration(name: string)` to Claude that dynamically attaches an MCP server and returns its topic instructions, available in query-mode sessions and hidden in worker-mode. The tool SHALL resolve the name through a single unified resolver: first via `loadMcpServer(name)` (external `data/mcp.json` entries), then via the per-session plugin-registered server registry on `McpServerManager`.

#### Scenario: Query-mode session kinds

- **WHEN** a query-mode session runs (reactions, DMs, mentions, autoRespond, threadReply, scheduled)
- **THEN** `attach_integration` is available to Claude

#### Scenario: Plugin-registered servers in the resolver

- **WHEN** the resolver falls through to the per-session plugin-registered server registry on `McpServerManager`
- **THEN** that registry holds the servers declared by plugins via `sdk.registerMcpServer`

#### Scenario: Attached tools are usable in the same turn

- **WHEN** an attach succeeds with a server config (from either source)
- **THEN** the server's tools are available within the SAME turn — they land in the searchable tool pool, so Claude surfaces them via `ToolSearch` and calls them without ending its turn
- **AND** the tool result text instructs Claude to continue in-turn rather than waiting for a "next turn"

#### Scenario: Genuine instructions-only entry skips setMcpServers

- **WHEN** the resolver returns nothing AND the registry entry exists (genuine instructions-only entry — e.g., a `data/config.json` entry without an `mcp.json` server AND without a plugin-registered server)
- **THEN** the tool skips `setMcpServers` and returns only the topic instructions

#### Scenario: Successful attach brings tools and instructions (external MCP-backed)

- **GIVEN** Claude is in a query-mode session with only always-on servers attached
- **AND** the registry has `metabase = { alwaysLoad: false, description: "..." }` and `data/mcp.json` has a `metabase` server
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **AND** after `setMcpServers` the SDK reports `metabase` as `connected`
- **THEN** the SDK's `setMcpServers` is called with the union of currently-attached servers and `metabase`
- **AND** the tool's text result SHALL begin with the literal string `Attached integration: metabase.` followed by the concatenated contents of `{role}/topics/metabase/*.md` resolved through the cascade
- **AND** when the topic folder contains multiple files (e.g., `metabase.md` and `company-dashboards.md`), all files are concatenated in alphabetical filename order under a single topic header; no per-file header is emitted
- **AND** the Metabase MCP tools (e.g., `mcp__metabase__*`) become available to Claude within the same turn (surfaced via `ToolSearch`)

#### Scenario: Successful attach brings tools and instructions (plugin-registered)

- **GIVEN** Claude is in a query-mode session with only always-on servers attached
- **AND** the trivia plugin has called `sdk.registerMcpServer("management", { autoload: false, description: "..." })` and bound tools `upsertSeason`, `upsertGame` etc. via the returned handle
- **AND** the effective registry contains `trivia:management = { alwaysLoad: false, description: "..." }`
- **AND** `data/mcp.json` has no `trivia:management` entry
- **WHEN** Claude calls `attach_integration({ name: "trivia:management" })`
- **AND** after `setMcpServers` the SDK reports `trivia:management` as `connected`
- **THEN** `loadMcpServer("trivia:management")` returns undefined, then `McpServerManager.getIntegrationServer("trivia:management")` returns the SDK server config built from the plugin's handle
- **AND** the SDK's `setMcpServers` is called with the union of currently-attached servers and the plugin's `trivia:management` server
- **AND** the tools (e.g., `mcp__trivia_management__upsert_season`) become available to Claude within the same turn (surfaced via `ToolSearch`)
- **AND** `session.attachedIntegrations` records `"trivia:management"`
- **AND** `mcpAttachHistory` records `outcome: "ok"` (NOT `"instructions_only"`, because tools were attached)

#### Scenario: Duplicate attach is idempotent

- **GIVEN** `metabase` is already attached in the current session
- **AND** the SDK reports `metabase` as `connected`
- **WHEN** Claude calls `attach_integration({ name: "metabase" })` again
- **THEN** the tool returns a success result with text `"Integration already attached: metabase. No additional action taken."`
- **AND** topic instructions are NOT re-injected (no duplicate content in the conversation)
- **AND** neither `setMcpServers` nor `reconnectMcpServer` is called

#### Scenario: Duplicate attach of a server that dropped reconnects it

- **GIVEN** `metabase` is already attached in the current session
- **AND** the SDK now reports `metabase` as `failed`
- **WHEN** Claude calls `attach_integration({ name: "metabase" })` again
- **THEN** `reconnectMcpServer("metabase")` is called and `setMcpServers` is NOT called
- **AND** when the SDK then reports `metabase` as `connected`, the tool returns the tools-registered note without re-injecting the topic instructions
- **AND** when the SDK still reports `metabase` as not `connected`, the tool returns a failure naming the status

#### Scenario: Baseline-loaded integration short-circuits when SDK reports it connected

- **GIVEN** the registry has `mongodb-prod = { alwaysLoad: true, description: "..." }`
- **AND** the session-start baseline includes `mongodb-prod`
- **AND** the SDK's `Query.mcpServerStatus()` reports `mongodb-prod` with `status: "connected"`
- **WHEN** Claude calls `attach_integration({ name: "mongodb-prod" })`
- **THEN** the tool returns a success result whose text indicates the integration is always-loaded and its tools are already available (e.g. `"Integration mongodb-prod is always-loaded as part of the session baseline — its tools are already available. No attach needed; proceed using the integration's tools directly."`)
- **AND** neither `setMcpServers` nor `reconnectMcpServer` is called
- **AND** topic instructions are NOT re-injected
- **AND** the attempt is recorded in `session.mcpAttachHistory` with `outcome: "duplicate"`

#### Scenario: Baseline-loaded integration reconnects when it failed

- **GIVEN** the registry has `mongodb-prod = { alwaysLoad: true, description: "..." }`
- **AND** the session-start baseline includes `mongodb-prod`
- **AND** the SDK's `Query.mcpServerStatus()` reports `mongodb-prod` with `status: "failed"`
- **WHEN** Claude calls `attach_integration({ name: "mongodb-prod" })`
- **THEN** the tool calls `reconnectMcpServer("mongodb-prod")` and does NOT call `setMcpServers`
- **AND** the resulting outcome (success only when the SDK then reports `connected`, failure otherwise) is reported and persisted using the real-attach paths

#### Scenario: Pending server settles before the result

- **GIVEN** Claude calls `attach_integration({ name: "metabase" })`
- **AND** after `setMcpServers` the SDK reports `metabase` as `pending`
- **WHEN** a later status read within the bounded wait reports `connected`
- **THEN** the tool succeeds
- **WHEN** instead every status read within the bounded wait reports `pending`
- **THEN** the tool returns a failure naming the `pending` status and stating that retrying may help
- **AND** `metabase` is not recorded as attached

#### Scenario: Server that needs auth fails without a retry

- **GIVEN** the SDK reports `monday` as `needs-auth`
- **WHEN** Claude calls `attach_integration({ name: "monday" })`
- **THEN** neither `setMcpServers` nor `reconnectMcpServer` is called
- **AND** the tool returns a failure naming the `needs-auth` status and stating that retrying will not help and the user should be told the integration is unavailable

#### Scenario: Status read failure falls back to the SDK call's result

- **GIVEN** `Query.mcpServerStatus()` throws
- **WHEN** Claude calls `attach_integration({ name: "metabase" })` for an unregistered `metabase`
- **AND** `setMcpServers` reports no error for `metabase`
- **THEN** the tool succeeds and records `metabase` as attached
- **AND** a warning is logged that the status could not be read
- **WHEN** instead `setMcpServers` reports an error for `metabase`
- **THEN** the tool returns a failure carrying that error and stating that retrying may help

#### Scenario: Status read fails only after a reconnect

- **GIVEN** `metabase` is registered and the SDK reports it as `failed`
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **AND** `reconnectMcpServer("metabase")` resolves
- **AND** the status read after the reconnect throws
- **THEN** the tool succeeds with the tools-registered note
- **AND** a warning is logged that the status could not be read

#### Scenario: Status read failure on a registered server

- **GIVEN** `Query.mcpServerStatus()` throws
- **AND** `metabase` is registered (session start or a previous attach)
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **THEN** neither `setMcpServers` nor `reconnectMcpServer` is called
- **AND** the tool returns the same success message it returns for a connected registered server
- **AND** a warning is logged that the status could not be read

#### Scenario: Unknown integration name

- **GIVEN** the registry has no entry named `frobnicator`
- **WHEN** Claude calls `attach_integration({ name: "frobnicator" })`
- **THEN** the tool returns an error result with text of the form `Unknown integration: frobnicator. Available integrations: <comma-separated list of all registry entry names, alphabetical>.`
- **AND** `setMcpServers` is NOT called
- **AND** the list includes every registry entry (both always-on and lazy) so Claude can see the full surface area

#### Scenario: Instructions-only integration (no server in either source)

- **GIVEN** the registry has `scheduling = { alwaysLoad: false, description: "..." }`
- **AND** `data/mcp.json` has no `scheduling` entry
- **AND** no plugin has called `sdk.registerMcpServer(...)` that resolves to `scheduling`
- **WHEN** Claude calls `attach_integration({ name: "scheduling" })`
- **THEN** the unified resolver returns undefined from both sources
- **AND** `setMcpServers` is NOT called
- **AND** the tool returns a success result with the topic instructions from `{role}/topics/scheduling/*.md`
- **AND** `session.attachedIntegrations` records `scheduling`
- **AND** `mcpAttachHistory` records `outcome: "instructions_only"`

#### Scenario: MCP connection failure during attach

- **GIVEN** `attach_integration("monday")` is called and the Monday MCP fails to connect (e.g., expired token)
- **WHEN** `setMcpServers` returns `{ errors: { monday: "auth failed" }, ... }`
- **AND** the SDK then reports `monday` as `failed`
- **THEN** the tool returns an error result of the form `Failed to attach monday: failed: auth failed` followed by the statement that retrying may help
- **AND** when the SDK instead reports `monday` as `needs-auth`, the result names `needs-auth` and states that retrying will not help
- **AND** `session.attachedIntegrations` does NOT record `monday`
- **AND** a thinking-indicator update reports the failure

#### Scenario: Reconnect that throws is a retryable failure

- **GIVEN** `metabase` is registered and the SDK reports it as `failed`
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **AND** `reconnectMcpServer("metabase")` throws
- **THEN** the tool returns a failure carrying the thrown error and stating that retrying may help
- **AND** `metabase` is not reported as attached or loaded

#### Scenario: setMcpServers reports no error but the server is not connected

- **GIVEN** `attach_integration("metabase")` is called for an unregistered `metabase`
- **WHEN** `setMcpServers` returns no error for `metabase`
- **AND** the SDK then reports `metabase` as `failed`
- **THEN** the tool returns a failure naming the `failed` status and stating that retrying may help
- **AND** `metabase` is not recorded as attached in the manager or in `session.attachedIntegrations`
- **AND** a later `attach_integration({ name: "metabase" })` calls `reconnectMcpServer("metabase")` because the SDK lists the server

### Requirement: attach_integration Reports Liveness From SDK Status

The `attach_integration` tool SHALL report a server as attached, registered, or loaded only when the SDK's `Query.mcpServerStatus()` reports it `connected` after the attach. Registration alone SHALL NOT count: a server registered with the SDK (session-start baseline, a previous attach, or a resumed attachment) that is not `connected` SHALL NOT be reported as attached or loaded.

#### Scenario: Registered but not connected is not reported loaded

- **GIVEN** a server registered with the SDK at session start
- **AND** the SDK reports it as not `connected`
- **WHEN** Claude calls `attach_integration` for it and the server never reaches `connected`
- **THEN** the tool does not report it as attached or loaded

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

### Requirement: attach_integration Attaches Absent Servers and Re-Checks Status

A server absent from the SDK's status list SHALL be attached through `setMcpServers(baseline ∪ attached ∪ {name})`. After any `setMcpServers` or reconnect call, the tool SHALL read the status again (settling `pending` as for a registered server): `connected` succeeds; any other status fails, and the server SHALL NOT be recorded as attached in the manager or in `session.attachedIntegrations`.

#### Scenario: Absent server attached and verified

- **GIVEN** the requested server is absent from the SDK's status list
- **WHEN** Claude calls `attach_integration` for it
- **THEN** the tool calls `setMcpServers(baseline ∪ attached ∪ {name})` and reads the status again
- **AND** it succeeds only when that status is `connected`

### Requirement: attach_integration Failure Result

A failure result from `attach_integration` SHALL name the server's status and the SDK's error text, and SHALL state whether calling `attach_integration` again may help (retryable: `failed` external server including connect timeouts, still `pending`, a `setMcpServers` error for the name, a thrown reconnect) or will not help (`needs-auth`, `disabled`, a `failed` in-process server).

#### Scenario: Non-retryable failure tells Claude to stop

- **WHEN** the failure will not help on retry (`needs-auth`, `disabled`, a `failed` in-process server)
- **THEN** Claude is told to stop using the integration and tell the user it is unavailable

### Requirement: attach_integration Status-Read Fallback

When `mcpServerStatus()` throws or is not bound, the status is unknown and the `attach_integration` tool SHALL fall back to the result of the SDK call it makes. Each fallback SHALL log a warning.

#### Scenario: Status unknown before acting

- **WHEN** the status read before acting is unknown
- **THEN** a registered server succeeds without a call
- **AND** an unregistered server is attached through `setMcpServers` and succeeds when it reports no error for the name

#### Scenario: Status unknown only after acting

- **WHEN** the read before acting worked but the read after acting is unknown
- **THEN** `setMcpServers` with no error for the name succeeds, and a `reconnectMcpServer` that resolved succeeds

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

### Requirement: Startup Baseline Token Smoke Test

The system SHALL, at bot startup, launch a small asynchronous Claude query per role tier (`user`, `dev`, `admin`) with the same MCP set, skill-plugin set, cascade, and user-prompt catalog blocks that tier would normally receive, and log each query's initial `cache_creation_input_tokens`.

#### Scenario: Baseline regression tripwire

- **WHEN** a change silently re-inflates the baseline (e.g., a new always-on MCP, a new eager skill plugin, a large topical file accidentally moved back to the baseline cascade)
- **THEN** the logged token counts show it, giving continuous, in-production visibility into the baseline prompt size

#### Scenario: Startup logs baseline token count per role

- **WHEN** the bot starts up (after config is loaded and before Slack event handlers are registered)
- **THEN** an asynchronous task kicks off a minimal query (a single-turn prompt like `"ping"` that returns immediately) for each role tier: `user`, `dev`, `admin`
- **AND** each query uses the same always-on MCP subset, cascade resolver output, integrations catalog, skill-packs catalog, and filtered skill-plugin set (`discoverEagerSkillPlugins`) that a real query for that role would receive
- **AND** the SkillsManager and McpServerManager are wired into the tool context so `list_skill_pack_skills`, `load_skill`, and `attach_integration` register into baseline exactly as they would for a real session
- **AND** each query is capped at `maxTurns: 1` and a short wall-clock timeout (e.g., 60s) so a slow MCP spawn never blocks the main event loop
- **AND** the `cache_creation_input_tokens` from the first assistant turn is logged at `info` level along with the role, in a single structured line (e.g. `baseline.tokens role=user tokens=18452`)
- **AND** the smoke test runs fire-and-forget — failures log a warning but never block startup

#### Scenario: Lazy-tagged skill pack excluded from baseline

- **GIVEN** `config.skillPlugins.marketingskills.lazyLoad === true`
- **WHEN** the startup smoke test runs for any role
- **THEN** `marketingskills` is NOT passed to the SDK as a `--plugin-dir` entry for the smoke query
- **AND** its 32 skill frontmatter entries are NOT part of the measured baseline
- **AND** the `AVAILABLE SKILL PACKS` catalog block contributes a single-line entry (`- marketingskills — …`) in place of the 32 frontmatter entries

#### Scenario: Eager skill pack still contributes to baseline

- **GIVEN** `config.skillPlugins.devtools.lazyLoad === false` (or no registry entry — eager by default)
- **WHEN** the startup smoke test runs
- **THEN** `devtools` is passed as a `--plugin-dir` entry and its full skill frontmatter enters the measured baseline, matching a real session

#### Scenario: Unmapped mcp.json server reflected in smoke-test output

- **GIVEN** a new mcp.json server was added without a registry entry (handled per "Unregistered mcp.json server is auto-loaded with a warning" above)
- **WHEN** the startup smoke test runs
- **THEN** the logged baseline reflects the auto-loaded server's cost, so operators can see the size impact alongside the existing unmapped-warning log line

#### Scenario: Smoke test respects role chain

- **GIVEN** `dev` role's cascade includes `dev/changes.md` (not loaded for `user`)
- **WHEN** the smoke test runs for `dev` and `user`
- **THEN** the two queries report different token counts reflecting their different cascades
- **AND** the difference is attributable to the role-specific instructions (verifiable by inspection)

### Requirement: Thinking-Indicator Visibility

The system SHALL update the Slack thinking indicator when `attach_integration` runs, so users can see when an integration is loading, has loaded, or failed.

#### Scenario: Start, success, and failure transitions

- **WHEN** `attach_integration("metabase")` is called
- **THEN** a `tool.start` event updates the thinking indicator to `Attaching metabase…`
- **AND** on success, the indicator updates to `Attached metabase`
- **AND** on failure, the indicator updates to `Failed to attach metabase: <error>`

### Requirement: Pre-Attached Topic Servers at Session Start

When a session's pre-attached topics include a name that resolves to an MCP server, the system SHALL include that server in the SDK's `mcpServers` option at session start, so its tools are part of the first turn's tool list and no `setMcpServers` call is made for it. A pre-attached name with no server behind it SHALL load instructions only. A pre-attached server whose config fails to load SHALL be logged and skipped without failing session start.

#### Scenario: Resolution covers both server sources

- **WHEN** the system resolves a pre-attached topic name
- **THEN** resolution covers external `data/mcp.json` entries present in the effective registry (via `loadMcpServer`), and plugin-registered on-demand servers (`sdk.registerMcpServer(name, { autoload: false })`, matched by their `<plugin>:<name>` integration name)

#### Scenario: Already-loaded names are not loaded a second time

- **WHEN** a pre-attached name is already carried by the session's resumed attachments, or is already among the always-on servers
- **THEN** it is NOT loaded a second time

#### Scenario: Deterministic mcpServers order

- **WHEN** sessions start with identical pre-attached topic lists
- **THEN** they yield an identical `mcpServers` order: external servers are merged in topic-list order after the always-on externals and before the clack and plugin servers
- **AND** plugin on-demand servers keep their place among the plugin servers

#### Scenario: External server named by a pre-attached topic loads with the session

- **GIVEN** the registry has `metabase` as `alwaysLoad: false` with a `data/mcp.json` entry
- **WHEN** a scheduled session starts with pre-attached topics `["response-rendering", "metabase"]`
- **THEN** the SDK's `mcpServers` option contains `metabase` alongside the always-on servers
- **AND** the `metabase` topic instructions are in the system prompt
- **AND** no `setMcpServers` call is made during session start

#### Scenario: Plugin on-demand server named by a pre-attached topic loads with the session

- **GIVEN** a plugin registered an on-demand server with integration name `trivia:management`
- **WHEN** a session starts with pre-attached topics `["trivia:management"]`
- **THEN** the `mcp__trivia_management__*` tools are in the session's tool list from the first turn

#### Scenario: Topic with no server stays instructions-only

- **WHEN** a session starts with pre-attached topics `["response-rendering"]`
- **THEN** the SDK's `mcpServers` option contains only the always-on servers

#### Scenario: Identical topic lists give identical server order

- **GIVEN** the registry has `github` as `alwaysLoad: true`
- **WHEN** two sessions start with pre-attached topics `["response-rendering", "sentry", "metabase"]`
- **THEN** both sessions' `mcpServers` options list `github`, `sentry`, `metabase`, then the clack and plugin servers, in that order

#### Scenario: Pre-attached name already resumed is not loaded twice

- **GIVEN** `session.attachedIntegrations` already contains `metabase` from a prior mid-session attach
- **AND** the session's pre-attached topics also include `metabase`
- **WHEN** the session starts
- **THEN** `loadMcpServer("metabase")` is called once
- **AND** `metabase` appears once in the SDK's `mcpServers` option

#### Scenario: attach_integration on a pre-attached, connected server is a no-op

- **GIVEN** a session that pre-attached `metabase` and loaded its server at session start
- **AND** the SDK reports `metabase` as `connected`
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **THEN** neither `setMcpServers` nor `reconnectMcpServer` is called
- **AND** the result states the instructions are already in the system prompt and any tools it provides are already loaded
- **AND** the topic instructions are not repeated in the result

#### Scenario: attach_integration on a pre-attached plugin on-demand server is a no-op

- **GIVEN** a session that pre-attached `trivia:management`, whose on-demand server loaded with the session
- **AND** the SDK reports `trivia:management` as `connected`
- **WHEN** Claude calls `attach_integration({ name: "trivia:management" })`
- **THEN** no `setMcpServers` call is made

#### Scenario: attach_integration on a pre-attached topic with no server is a no-op

- **GIVEN** a session that pre-attached `response-rendering`
- **WHEN** Claude calls `attach_integration({ name: "response-rendering" })`
- **THEN** no `setMcpServers` call is made
- **AND** the topic instructions are not repeated in the result

#### Scenario: Failed pre-load recovers through attach_integration

- **GIVEN** a session that pre-attached `metabase` but `loadMcpServer("metabase")` threw at session start
- **WHEN** the session starts
- **THEN** a warning is logged and the session runs without `metabase` in `mcpServers`
- **WHEN** Claude then calls `attach_integration({ name: "metabase" })`
- **AND** after `setMcpServers` the SDK reports `metabase` as `connected`
- **THEN** the tool performs a real attach via `setMcpServers`
- **AND** the result carries the tools-registered note without the topic instructions
- **WHEN** Claude calls `attach_integration({ name: "metabase" })` again while the SDK still reports it `connected`
- **THEN** no further `setMcpServers` call is made

#### Scenario: Config load that throws during pre-attached recovery is a failed attach

- **GIVEN** a session that pre-attached `metabase` but `loadMcpServer("metabase")` threw at session start
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **AND** `loadMcpServer("metabase")` throws again
- **THEN** the tool returns a failure result carrying the load error, not an unhandled error
- **AND** neither `setMcpServers` nor `reconnectMcpServer` is called
- **AND** `metabase` is not recorded as attached

#### Scenario: Pre-attached server whose connection failed reconnects through attach_integration

- **GIVEN** a session that pre-attached `metabase` and loaded it at session start
- **AND** the SDK reports `metabase` as `failed`
- **WHEN** Claude calls `attach_integration({ name: "metabase" })`
- **THEN** the tool calls `reconnectMcpServer("metabase")` and does NOT call `setMcpServers`
- **AND** when the SDK then reports `metabase` as `connected`, the result carries the tools-registered note without the topic instructions

#### Scenario: Pre-attached server that stays down is never reported loaded

- **GIVEN** a scheduled session that pre-attached `gcp-observability`, whose session-start connection timed out
- **AND** the SDK reports `gcp-observability` as `failed` throughout
- **WHEN** Claude calls `attach_integration({ name: "gcp-observability" })` repeatedly
- **THEN** every call reconnects through `reconnectMcpServer` and returns a failure naming the `failed` status and the SDK's error, stating that retrying may help
- **AND** no call returns the tools-registered note or the "already loaded" statement
- **AND** `gcp-observability` is never recorded as attached

### Requirement: attach_integration on a Pre-Attached Name

`attach_integration` called with a pre-attached name SHALL NOT re-inject the topic's instructions. For a pre-attached name with no server behind it, or whose server the SDK reports `connected`, the tool SHALL make no `setMcpServers` or reconnect call, and its result SHALL state that the instructions are already in the system prompt and any tools it provides are already loaded — a statement it SHALL NOT make for a non-`connected` server.

#### Scenario: Pre-attached connected server short-circuits

- **GIVEN** a session that pre-attached a name whose server the SDK reports `connected`
- **WHEN** Claude calls `attach_integration` with that name
- **THEN** no `setMcpServers` or reconnect call is made, and the result states the instructions are already in the system prompt and any tools the integration provides are already loaded, without repeating the topic instructions

### Requirement: Recovery of a Pre-Attached Server

A pre-attached server the session lacks or that is not `connected` SHALL be recovered by the `attach_integration` Tool requirement's liveness rules. A recovery that ends `connected` SHALL return the tools-registered note without the topic instructions; any other end SHALL return the failure result with its status and retry guidance.

#### Scenario: Recovery path by state

- **WHEN** a pre-attached server is recovered through `attach_integration`
- **THEN** a server whose pre-load failed is loaded once and attached through `setMcpServers`, a registered external server reported `failed` is reconnected through `reconnectMcpServer`, and a registered in-process server reported `failed` fails without retry
- **AND** `pending`, `needs-auth`, `disabled`, and the status-read fallback behave as in the `attach_integration` Tool requirement

#### Scenario: Config load that throws during recovery

- **WHEN** a config load throws during recovery
- **THEN** it is reported as a failed attach, with the statement that retrying may help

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
