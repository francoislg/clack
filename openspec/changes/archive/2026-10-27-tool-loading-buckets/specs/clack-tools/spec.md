# Spec Delta

## ADDED Requirements

### Requirement: Core Group Membership

Each core query tool SHALL belong to the inline set or to exactly one core group, as listed in this requirement's scenarios. A tool's role and config gates SHALL be unchanged by its group. The admin tools the admin registration requirements name SHALL be registered in `clack:admin`.

#### Scenario: Inline set

- **WHEN** a query turn starts
- **THEN** the inline set, gates allowing, holds `submit_response`, `attach_integration`, `list_skill_pack_skills`, `load_skill`, `recall`, `remember`, `forget`, `list_repositories`, `git_log`, `deepen_history`, `random_roll`, `fetch_slack_message`, `fetch_channel_messages`, `view_slack_file`, `find_user`, `find_channel`, `find_emoji`, `describe_emoji`, `search_messages`, `switch_delivery_context`, `add_reaction`, `remove_reaction`, `upload_file`, `stop_tracking`, `find_pull_requests`, `find_recent_interactions`, `update_user`, `unshare_connection_resource`, `propose_change`, `request_update`, `cancel_worker_run` and `run_test`

#### Scenario: clack:scheduling

- **WHEN** `clack:scheduling` loads
- **THEN** it holds `schedule_reminder`, `list_reminders`, `cancel_reminder`, `create_scheduled_message`, `list_scheduled_messages`, `get_scheduled_message`, `get_scheduled_message_runs`, `cancel_scheduled_message`, `update_scheduled_message` and `run_scheduled_message_now`

#### Scenario: clack:admin

- **WHEN** `clack:admin` loads for an admin
- **THEN** it holds `admin_read_file`, `admin_write_file`, `admin_describe_config_file`, `admin_restart_app`, `admin_set_env`, `admin_list_env`, `admin_set_role`, `admin_delete_message`, `admin_list_error_reports`, `admin_read_error_report`, `list_config_files`, `read_config_file`, `get_session_trace` and `propose_config_update`

#### Scenario: clack:auto-respond

- **WHEN** `clack:auto-respond` loads for an admin
- **THEN** it holds `list_auto_respond_rules`, `add_auto_respond_rule`, `update_auto_respond_rule`, `toggle_auto_respond_rule` and `delete_auto_respond_rule`

#### Scenario: clack:investigations

- **WHEN** `clack:investigations` loads
- **THEN** it holds `start_investigation`, `follow_thread`, `unfollow_thread`, `list_followed_threads` and `close_investigation`
- **AND** the investigate reaction starts an investigation whether or not the group is loaded

#### Scenario: clack:skills-authoring

- **WHEN** `clack:skills-authoring` loads
- **THEN** it holds `list_user_skills`, `propose_skill_create`, `propose_skill_update`, `propose_skill_disable` and `propose_skill_restore`

#### Scenario: clack:slack-files

- **WHEN** `clack:slack-files` loads
- **THEN** it holds `read_canvas`, `create_canvas`, `edit_canvas`, `read_list`, `get_list_item`, `add_list_items`, `update_list_items`, `delete_list_items` and `create_list`

#### Scenario: clack:history

- **WHEN** `clack:history` loads
- **THEN** it holds `find_sessions`, `find_session_transcript`, `get_conversation_stats`, `find_changes`, `resolve_review_thread`, `archive`, `get_archived` and `prune_archive`

## MODIFIED Requirements

### Requirement: In-Process MCP Tool Server

The system SHALL provide in-process MCP tool servers using the Agent SDK's `createSdkMcpServer()` function. In query mode the assembly SHALL return a `Record<string, McpServerConfig>` containing one `clack` server for the core inline set, one `clack_<group>` server per core group the turn loads at start, and the plugin servers the turn loads. In worker mode the assembly SHALL return a single `clack` server instance.

#### Scenario: Query-mode tool assembly returns a record of MCP servers

- **WHEN** `askClaude()` prepares a query and calls the query-mode tool assembly
- **THEN** the assembly returns an `mcpServers` record whose keys include `clack`, each core group loaded at start (for example `clack_scheduling`) and each plugin server the turn loads
- **AND** the caller spreads this record into the Agent SDK's `mcpServers` option alongside external servers (GitHub, Sentry, etc.)
- **AND** each server is scoped to the lifetime of that single query

#### Scenario: Core groups not loaded at start are attachable

- **WHEN** the query-mode assembly runs and `clack:admin` is not loaded at start
- **THEN** `clack_admin` is absent from the returned record
- **AND** its server is registered with the MCP manager so `attach_integration("clack:admin")` can attach it

#### Scenario: Worker-mode tool assembly returns a single server

- **WHEN** a worker Claude invocation is prepared
- **THEN** the assembly returns a single `clack` MCP server
- **AND** no plugin servers are produced in worker mode
- **AND** the server is passed in the `mcpServers` option to the Agent SDK `query()` call

#### Scenario: Tool server captures query context via closure

- **WHEN** a tool server is built
- **THEN** tool handlers close over the provided context (query or worker)
- **AND** tool handlers do NOT require Claude to pass context as tool parameters

#### Scenario: Reaction tools registered when Slack client available

- **WHEN** the `clack` core tool server is built in query mode
- **AND** a Slack client is available in the context
- **THEN** the core server registers the `add_reaction` and `remove_reaction` tools
- **AND** both tools are available to all roles (no role gating)

### Requirement: Role-Based Tool Gating

The system SHALL register tools based on the user's role, workflow configuration, feature flags, and active plugins. Core inline tools go into the `clack` MCP server and each core group's tools into its `clack_<key>` server; plugin tools go into each plugin's own MCP server. Plugin-registered tools are included when the user's role meets the declared minimum.

#### Scenario: Member user tool set

- **WHEN** the user has the member role in query mode
- **THEN** the `clack` server registers the inline core query tools and `submit_response`
- **AND** registers `find_user`, `find_emoji`, and `upload_file` if a Slack client is available
- **AND** registers scheduling tools on `clack:scheduling` if `allowScheduledMessages` is enabled and a Slack client is available, in the turn's tool list once that group is loaded
- **AND** each plugin server registers that plugin's tools where the declared minimum role is `member`
- **AND** plugin servers do NOT register tools with a higher minimum role

#### Scenario: Dev user tool set with plugins

- **GIVEN** the changes workflow is enabled for the trigger type
- **AND** a plugin has registered tools with minimum role `dev`
- **WHEN** the user has the dev role (or higher) in query mode
- **THEN** the `clack` server registers all inline core query tools, change tools, and `submit_response`, and each core group registers the tools the user's role allows
- **AND** each plugin server registers that plugin's tools with minimum role `member` or `dev`
- **AND** plugin servers do NOT register tools with minimum role `admin` or `owner`

#### Scenario: Plugin tools not included in worker mode

- **WHEN** the tool server is built with mode `"worker"`
- **THEN** the assembly produces only the `clack` core worker server (`git_push`, `ensure_pr`, `merge_pr`, `close_pr`, `report_status`)
- **AND** no plugin MCP servers are produced
- **AND** plugin tool registration is strictly query-mode only

#### Scenario: Plugin tools live in per-plugin servers, not in `clack`

- **GIVEN** plugins have registered tools
- **WHEN** the query-mode assembly runs
- **THEN** each plugin's tools are placed in a dedicated `createSdkMcpServer({ name: pluginName, ... })` instance
- **AND** no plugin tool is added to the `clack` server
- **AND** Claude sees each plugin's tools as `mcp__<plugin>__<tool>`

#### Scenario: Tool name collision with core tools is structurally impossible

- **GIVEN** a plugin registers a tool with the same bare name as a core tool (e.g., `submit_response`)
- **WHEN** the query-mode assembly runs
- **THEN** both tools load successfully because they live in different MCP servers
- **AND** Claude sees the core tool as `mcp__clack__submit_response` and the plugin tool as `mcp__<plugin>__submit_response`
- **AND** no warning about duplication is logged

#### Scenario: Tools absent until the group loads

- **WHEN** a query turn has not loaded a core group (attached through `attach_integration("clack:<key>")`, pre-attached, or resumed)
- **THEN** none of that group's tools are in the turn's tool list, whatever the user's role
- **AND** the inline tools the gates allow are in the tool list from the first turn

### Requirement: Admin Config Tool Registration

The system SHALL register admin config tools (`admin_read_file`, `admin_write_file`, `admin_restart_app`) on the core group `clack:admin` for users with admin or owner role, in a turn's tool list once that group is loaded.

#### Scenario: Admin tools registered for admin users

- **WHEN** the tool server is built in query mode
- **AND** the user has admin or owner role
- **THEN** `admin_read_file`, `admin_write_file`, and `admin_restart_app` are registered on `clack:admin`
- **AND** they are in the turn's tool list once `clack:admin` is loaded: attached through `attach_integration("clack:admin")`, pre-attached, or resumed

#### Scenario: Admin tools not registered for non-admin users

- **WHEN** the tool server is built in query mode
- **AND** the user has member or dev role
- **THEN** `admin_read_file`, `admin_write_file`, and `admin_restart_app` are NOT registered

### Requirement: Admin Env Tool Registration

The system SHALL register admin env tools (`admin_set_env`, `admin_list_env`) on the core group `clack:admin` for users with admin or owner role, in a turn's tool list once that group is loaded.

#### Scenario: Admin env tools registered for admin users

- **WHEN** the tool server is built in query mode
- **AND** the user has admin or owner role
- **THEN** `admin_set_env` and `admin_list_env` are registered on `clack:admin`
- **AND** they are in the turn's tool list once `clack:admin` is loaded

#### Scenario: Admin env tools not registered for non-admin users

- **WHEN** the tool server is built in query mode
- **AND** the user has member or dev role
- **THEN** `admin_set_env` and `admin_list_env` are NOT registered

### Requirement: Admin Role Tool Registration

The system SHALL register `admin_set_role` on the core group `clack:admin` for users with admin or owner role, in a turn's tool list once that group is loaded.

#### Scenario: Admin role tool registered for admin users

- **WHEN** the tool server is built in query mode
- **AND** the user has admin or owner role
- **THEN** `admin_set_role` is registered on `clack:admin`
- **AND** it is in the turn's tool list once `clack:admin` is loaded

#### Scenario: Admin role tool not registered for non-admin users

- **WHEN** the tool server is built in query mode
- **AND** the user has member or dev role
- **THEN** `admin_set_role` is NOT registered

### Requirement: Query Tools

The system SHALL provide read-only query tools for discovering system state. `find_sessions` and `find_changes` SHALL be registered on the core group `clack:history`, and `list_config_files` on `clack:admin`; each is in a turn's tool list once its group is loaded.

#### Scenario: list_repositories tool

- **WHEN** Claude calls `list_repositories`
- **THEN** the tool returns only repositories the current user has read access to
- **AND** each entry includes name, description, and whether the user has write access
- **AND** repositories below the user's read threshold are omitted entirely

#### Scenario: find_sessions tool

- **WHEN** Claude calls `find_sessions` with optional filters (status, repo, branch) in a turn that has loaded `clack:history`
- **THEN** the tool returns matching change sessions only for repositories the user can read
- **AND** sessions for invisible repositories are omitted

#### Scenario: find_changes tool

- **WHEN** Claude calls `find_changes` with optional filters (repo, status) in a turn that has loaded `clack:history`
- **THEN** the tool returns active change requests only for repositories the user can read
- **AND** changes for invisible repositories are omitted

#### Scenario: find_pull_requests tool

- **WHEN** Claude calls `find_pull_requests` with required `repo` and optional `branch` filter
- **THEN** the tool queries GitHub for open PRs on that repository
- **AND** returns PR summaries only for repositories the user can read
- **AND** PRs for invisible repositories are not queryable

#### Scenario: find_user tool

- **WHEN** Claude calls `find_user` with a `query` array of search terms
- **THEN** the tool searches workspace members using the `UsersCache` abstraction
- **AND** returns matching users with userId, username, and displayName

#### Scenario: find_emoji tool

- **WHEN** Claude calls `find_emoji` with a `query` string
- **THEN** the tool searches custom workspace emojis using the `EmojiCache` abstraction
- **AND** returns matching emojis with name, URL, and optional alias information

#### Scenario: git_log tool

- **WHEN** Claude calls `git_log` with required `repo` and optional `args` array
- **THEN** the tool executes `git log` on the local repository clone
- **AND** returns raw output with shallow-clone metadata
- **AND** only queries repositories the user has read access to

#### Scenario: deepen_history tool

- **WHEN** Claude calls `deepen_history` with required `repo` and optional `commits` or `full` parameters
- **THEN** the tool fetches additional commit history for the local repository clone
- **AND** only operates on repositories the user has read access to

#### Scenario: list_config_files tool

- **WHEN** Claude calls `list_config_files` in a turn that has loaded `clack:admin`
- **THEN** the tool returns the list of known instruction files with filename and status (customized, default, or not created)

### Requirement: find_session_transcript Tool Registration

The system SHALL register the `find_session_transcript` tool on the core group `clack:history`, available to all user roles once that group is loaded, paired with `find_recent_interactions` to enable full-transcript retrieval after a listing call.

#### Scenario: Tool available to all roles

- **WHEN** `buildQueryTools` assembles the tool list for a turn that has loaded `clack:history` (attached through `attach_integration("clack:history")`, pre-attached, or resumed)
- **THEN** `find_session_transcript` is included regardless of the user's role (member, dev, admin, owner)

#### Scenario: Tool not available in worker mode

- **WHEN** `buildWorkerTools` assembles the tool list
- **THEN** `find_session_transcript` is NOT included (worker mode has no need for session transcripts)

#### Scenario: Tool visibility in tool-name validator

- **WHEN** the tool-name validator compiles the registry
- **THEN** `find_session_transcript` is included as a known query tool name

### Requirement: create_scheduled_message Tool

The system SHALL provide a `create_scheduled_message` tool for creating cron jobs through conversation, registered on the core group `clack:scheduling` and in a turn's tool list once that group is loaded.

#### Scenario: Create a recurring dynamic job

- **WHEN** Claude calls `create_scheduled_message` with `channel`, `cronExpression`, `prompt`, and `timezone`
- **THEN** the tool resolves the channel name to an ID (if needed)
- **AND** validates the cron expression using `cron-parser`
- **AND** creates the cron job with the creator's user ID
- **AND** returns the job ID, next run time, and human-readable schedule

#### Scenario: Create a static job

- **WHEN** Claude calls `create_scheduled_message` with `channel`, `cronExpression`, `staticMessage`, and `timezone`
- **THEN** the tool creates a cron job that posts the static message directly (no Claude session)

#### Scenario: Create a one-shot job

- **WHEN** Claude calls `create_scheduled_message` with `oneShot: true`
- **THEN** the tool creates a job that auto-deletes after its first execution

#### Scenario: Create with skipConditions

- **WHEN** Claude calls `create_scheduled_message` with a non-empty `skipConditions` string
- **THEN** the tool stores the conditions on the cron job verbatim
- **AND** subsequent runs of the job evaluate the conditions and may skip delivery
- **AND** the tool response indicates that skip conditions were captured

#### Scenario: Create with submitResponseMode

- **WHEN** Claude calls `create_scheduled_message` with `submitResponseMode` set to one of `"always"`, `"optional"`, or `"skipped"`
- **THEN** the tool stores the value on the cron job verbatim
- **AND** subsequent runs use the mode to select the `submit_response` schema variant (see the `submit-response-mode` capability)
- **AND** the tool response confirms the chosen mode

#### Scenario: Create without submitResponseMode

- **WHEN** Claude calls `create_scheduled_message` without `submitResponseMode` (field omitted)
- **THEN** the tool stores the job with no `submitResponseMode` field
- **AND** subsequent runs use today's auto-derivation rules (allowSkip from triggerType + skipConditions)

#### Scenario: Invalid submitResponseMode is rejected

- **WHEN** Claude calls `create_scheduled_message` with `submitResponseMode: "bogus"` (not one of the three valid values)
- **THEN** the tool returns a validation error identifying the offending field
- **AND** no cron job is created

#### Scenario: Specify repositories for dynamic jobs

- **WHEN** Claude calls `create_scheduled_message` with `repositories` array
- **THEN** the tool validates that the creator has read access to the specified repositories
- **AND** stores them on the job for use during execution

#### Scenario: Invalid cron expression

- **WHEN** Claude calls `create_scheduled_message` with an unparseable cron expression
- **THEN** the tool returns an error describing the issue

#### Scenario: Channel resolution failure

- **WHEN** the specified channel cannot be found or the bot is not a member
- **THEN** the tool returns an error indicating the channel issue

#### Scenario: Tool gating

- **WHEN** the tool server is built
- **AND** `allowScheduledMessages` is enabled in config
- **AND** a Slack client is available
- **THEN** the `create_scheduled_message` tool is registered on `clack:scheduling`
- **AND** it is in the turn's tool list once `clack:scheduling` is loaded: attached through `attach_integration("clack:scheduling")`, pre-attached, or resumed
