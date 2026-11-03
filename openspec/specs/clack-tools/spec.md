# clack-tools Specification

## Purpose

In-process MCP tool server providing query, action, and presentation tools to Claude during Slack bot queries. Tools are built per-query with closure-captured context and gated by user role.

## Requirements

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

### Requirement: Tool Context

The system SHALL provide active change information as prompt context, not as tool gating criteria.

#### Scenario: Context includes user identity and role

- **WHEN** the tool builder is called in query mode
- **THEN** the context includes the user's Slack ID and resolved role (member, dev, admin, owner)

#### Scenario: Active change as prompt context

- **WHEN** the tool builder is called in query mode
- **AND** the thread's session has `activeChange` populated
- **THEN** the active change details (branch, repo, status, PR URL) are included in the prompt sent to Claude
- **AND** these details do NOT affect which tools are registered

#### Scenario: No active change

- **WHEN** the tool builder is called in query mode
- **AND** the thread's session has no `activeChange`
- **THEN** no active change context is included in the prompt
- **AND** the same tools are available as when an active change exists (for the same role)

#### Scenario: Context includes filtered repositories

- **WHEN** the tool builder is called in query mode
- **THEN** the context includes only repositories the user has read access to
- **AND** tools operate on this filtered list, not the full config

#### Scenario: Context includes optional Slack client

- **WHEN** the tool builder is called in query mode from a real Slack interaction
- **THEN** the context includes a Slack `WebClient` instance
- **AND** tools that require Slack API access (such as `find_user`) use this client

#### Scenario: Context includes referenced Slack items

- **WHEN** the tool builder is called in query mode
- **THEN** the context includes `availableRefs`, a Map of reference id to resolved Slack reference (kind, reader, facts, and whether it came from the current message)
- **AND** it holds the references resolved from the current message, the session's original trigger and the thread context

#### Scenario: Worker context includes worktree and session info

- **WHEN** the tool builder is called in worker mode
- **THEN** the context includes mode `"worker"`, the worktree path, branch name, repo name, and repo URL
- **AND** includes the Slack channel ID and thread timestamp (for `report_status`)
- **AND** includes the change session ID (for session state updates)
- **AND** includes the app configuration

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

### Requirement: find_recent_interactions Tool Registration

The system SHALL register the `find_recent_interactions` tool in the query tool set, available to all user roles.

#### Scenario: Tool available to all roles

- **WHEN** `buildQueryTools` assembles the tool list
- **THEN** `find_recent_interactions` is included regardless of the user's role (member, dev, admin, owner)

#### Scenario: Tool not available in worker mode

- **WHEN** `buildWorkerTools` assembles the tool list
- **THEN** `find_recent_interactions` is NOT included (worker mode has no need for session history)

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

### Requirement: find_pull_requests Query Tool

The system SHALL provide a `find_pull_requests` query tool that queries GitHub for pull requests on a repository, filterable by state, branch, and date. List results SHALL be lean by construction — they SHALL NOT include PR bodies — and SHALL be paginated. Retrieving a single PR's full body/diff/reviews SHALL be delegated to the `github` MCP rather than this tool.

#### Scenario: Query PRs for a repository

- **WHEN** Claude calls `find_pull_requests` with a required `repo` parameter and a `state` filter (`open`, `closed`, `merged`, or `all`)
- **THEN** the tool queries the GitHub API for pull requests on that repository in the requested state
- **AND** returns a lean array of PR summaries, each containing `number`, `title`, `state`, `branch`, `author`, `createdAt`, `updatedAt`, `mergedAt` (when merged), and `url`
- **AND** the summaries SHALL NOT include the PR `body`
- **AND** only queries repositories the user has read access to

#### Scenario: Filter PRs by branch name

- **WHEN** Claude calls `find_pull_requests` with an optional `branch` parameter
- **THEN** the tool filters results to PRs whose head branch contains the given string (partial match)

#### Scenario: Filter PRs by date

- **WHEN** Claude calls `find_pull_requests` with an optional `since` (ISO 8601) parameter
- **THEN** the tool returns only PRs whose relevant date (merged date for `merged` state, otherwise updated date) is on or after `since`

#### Scenario: Paginated, capped results

- **WHEN** Claude calls `find_pull_requests` with optional `offset` and `limit` parameters
- **THEN** the tool applies state/branch/since filtering, then returns the `limit`-sized slice starting at `offset` (default `offset` 0, default and bounded `limit`)
- **AND** the response includes the total filtered count alongside the returned slice and the applied `offset`/`limit`, so further pages can be requested
- **AND** the returned slice stays within the shared output budget

#### Scenario: Fetch cap is surfaced

- **WHEN** the GitHub query returns a full page (the maximum PRs fetched in one request)
- **THEN** the response includes `fetchCapped: true`, signaling that older matching PRs may exist beyond the fetched page and that `total`/pagination are bounded to that page
- **AND** when the page is not full, `fetchCapped` is omitted

#### Scenario: Look up one PR by number

- **WHEN** Claude calls `find_pull_requests` with an optional `number` parameter
- **THEN** the tool fetches that PR directly from GitHub, whatever its age, without listing
- **AND** returns it as `pullRequest`, one lean summary with the same fields and no `body`
- **AND** the `branch`, `since`, `offset` and `limit` parameters are ignored

#### Scenario: Retrieving a single PR's body is delegated

- **WHEN** Claude needs a single PR's full body, diff, or reviews
- **THEN** the `find_pull_requests` tool description directs Claude to attach the `github` integration and fetch that PR by number
- **AND** `find_pull_requests` itself does NOT return PR body content

#### Scenario: Repository not found

- **WHEN** Claude calls `find_pull_requests` with a repo name not in configuration
- **THEN** the tool returns an error listing available repositories

#### Scenario: Repository not visible to user

- **WHEN** Claude calls `find_pull_requests` targeting a repo the user cannot read
- **THEN** the tool returns an error indicating the repo is not accessible

### Requirement: fetch_slack_message Query Tool

The system SHALL provide a `fetch_slack_message` query tool that fetches a Slack message and its thread context from a URL, with pagination support.

#### Scenario: Tool registered when Slack client available

- **WHEN** the tool server is built in query mode
- **AND** a Slack client is available in the context
- **THEN** the tool server registers the `fetch_slack_message` tool

#### Scenario: Fetch thread with default pagination

- **WHEN** Claude calls `fetch_slack_message` with a valid Slack message URL
- **AND** no `page` or `limit` parameters are provided
- **THEN** the tool fetches the thread via `conversations.replies` using the message's timestamp
- **AND** returns up to 5 messages (the default limit) starting from the beginning of the thread, in chronological order (oldest first)
- **AND** includes `has_more: true` if additional messages exist beyond the returned page

#### Scenario: Fetch thread with custom page and limit

- **WHEN** Claude calls `fetch_slack_message` with `page: 1` and `limit: 20`
- **THEN** the tool fetches enough messages to cover the requested page window
- **AND** returns the second page of 20 messages, skipping the first 20
- **AND** includes `has_more` indicating whether more messages exist

#### Scenario: Fetch standalone message with no thread

- **WHEN** Claude calls `fetch_slack_message` with a URL pointing to a message that has no thread replies
- **THEN** the tool returns that single message
- **AND** includes `has_more: false`

#### Scenario: Fetch message from thread reply URL

- **WHEN** Claude calls `fetch_slack_message` with a URL containing a `?thread_ts=` query parameter
- **THEN** the tool uses the `thread_ts` as the parent timestamp for `conversations.replies`
- **AND** returns paginated messages from the full thread (not just the linked reply)

#### Scenario: Message response format

- **WHEN** the tool returns messages
- **THEN** each message includes: user display name, text, timestamp, and bot flag
- **AND** `<@USERID>` mentions in message text are resolved to readable display names
- **AND** files attached to or referenced in each message are registered in `ctx.availableRefs` and listed in that message's `files` entry with their kind and reader tool
- **AND** reactions are included as a structured array with emoji name and resolved usernames, omitted when no reactions exist
- **AND** the response includes `channel`, `thread_ts`, `message_count`, `page`, `limit`, and `has_more`

#### Scenario: Page beyond thread length

- **WHEN** Claude calls `fetch_slack_message` with a `page` value that exceeds the thread's message count
- **THEN** the tool returns an empty messages array with `message_count: 0` and `has_more: false`

#### Scenario: Fetch exceeds maximum cap

- **WHEN** Claude calls `fetch_slack_message` with `page` and `limit` values where `(page + 1) * limit` exceeds 200
- **THEN** the tool returns an error result indicating the requested range exceeds the maximum fetch cap

#### Scenario: A file reference instead of a message link

- **WHEN** Claude calls `fetch_slack_message` with a Slack file id or file URL
- **THEN** the tool returns an error naming the file's kind and its reader tool

#### Scenario: Invalid Slack message URL

- **WHEN** Claude calls `fetch_slack_message` with a value that is no Slack reference
- **THEN** the tool returns an error result indicating invalid URL format

#### Scenario: Slack client not available

- **WHEN** the tool is called without a Slack client in the context
- **THEN** the tool returns an error result indicating the Slack client is unavailable

#### Scenario: Empty thread result

- **WHEN** the Slack API returns no messages for the given timestamp
- **THEN** the tool returns an error result indicating the message or thread was not found

### Requirement: Action Tools

The system SHALL provide action tools that validate intent and return staged references.

#### Scenario: propose_change tool validates and stages

- **WHEN** Claude calls `propose_change` with branch, description, and repo
- **THEN** the tool validates: branch follows `clack/{type}/{name}` convention, repo exists in configuration, user has write access to the repo
- **AND** checks for existing worktrees on the same branch
- **AND** on success, stages the intent and returns a ref ID
- **AND** on failure, returns an error message Claude can use to retry

#### Scenario: propose_change rejects insufficient write access

- **GIVEN** a user's role is below the repo's `access.write` threshold
- **WHEN** Claude calls `propose_change` targeting that repo
- **THEN** the tool returns an error indicating the user does not have write access to this repository

#### Scenario: propose_change detects existing worktree

- **GIVEN** a worktree already exists for the specified branch and repo
- **WHEN** Claude calls `propose_change`
- **THEN** the tool returns the existing worktree info (branch, status, last activity) alongside the ref ID
- **AND** Claude can present a choice to the user: resume existing or start fresh

#### Scenario: propose_config_update tool validates and stages

- **WHEN** Claude calls `propose_config_update` with file and content
- **THEN** the tool validates: filename is in the known instruction files list, content is non-empty
- **AND** on success, stages the intent and returns a ref ID
- **AND** on failure, returns an error message Claude can use to retry

#### Scenario: Action tool retry on validation error

- **GIVEN** Claude calls an action tool with invalid parameters
- **WHEN** the tool returns an error
- **THEN** Claude receives the error message in the tool response
- **AND** Claude can call the tool again with corrected parameters

#### Scenario: cancel_worker_run registered alongside change tools

- **WHEN** the tool server is built in query mode
- **AND** the user has dev+ role and changes workflow is enabled
- **THEN** `cancel_worker_run` is registered alongside `propose_change` and `request_update`
- **AND** accepts optional `target_user_id` (admin/owner only) and optional `reason`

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

### Requirement: list_scheduled_messages Tool

The system SHALL provide a `list_scheduled_messages` tool for listing cron jobs, accepting optional `channel`, `plugin`, and `includeOtherUsers` arguments. Filters (`channel`, `plugin`) SHALL always narrow within the chosen scope and SHALL NOT depend on `includeOtherUsers` to produce non-empty results when matching rows exist in the scope. The tool SHALL NOT accept an `all: true` argument.

#### Scenario: Argument meanings

- **WHEN** Claude passes arguments to `list_scheduled_messages`
- **THEN** `channel` filters results to jobs targeting the named channel (string ID or human name), and `plugin` filters results to jobs whose `plugin` field matches AND `pluginManaged === true`
- **AND** `includeOtherUsers` (boolean, admin/owner only), when `true`, additionally includes jobs created by users other than the caller; when `false` or omitted (or when the caller is not an admin/owner), the result set is limited to "the caller's own jobs PLUS all plugin-managed jobs (`createdBy === null`)"
- **AND** `includeOtherUsers` carries the admin-only privacy-bypass semantics for cross-user visibility

#### Scenario: Default scope lists caller's jobs and plugin-managed jobs

- **GIVEN** the registry contains a user-created job owned by the caller, a user-created job owned by a different user, and a plugin-managed job (`createdBy: null`, `pluginManaged: true`)
- **WHEN** Claude calls `list_scheduled_messages` with no arguments
- **THEN** the response includes the caller's job
- **AND** the response includes the plugin-managed job
- **AND** the response does NOT include the other user's job
- **AND** each entry includes: id, channel, human-readable schedule, prompt/staticMessage summary, enabled status, last run info
- **AND** each entry includes `skipConditions` when set on the job (omitted otherwise). `skipConditions` is returned to anyone allowed to see the job (creator for their own jobs, admins/owners for all jobs) — it mirrors the visibility of `prompt` and `requiredTools`
- **AND** each entry's last-run status SHALL surface `"skipped"` distinctly from `"success"` and `"error"` when the most recent run was skipped

#### Scenario: List jobs for a channel applies within default scope

- **WHEN** Claude calls `list_scheduled_messages` with `channel: "C123"`
- **THEN** the tool returns only jobs targeting that channel within the default scope (caller's own + plugin-managed)
- **AND** plugin-managed jobs whose `channel` matches SHALL be included
- **AND** plugin-managed channelless jobs (those with no `channel` set) SHALL NOT match a channel filter

#### Scenario: List jobs for a plugin returns plugin-managed jobs in default scope

- **GIVEN** the registry contains a plugin-managed trivia job
- **WHEN** Claude calls `list_scheduled_messages` with `plugin: "trivia"` and no other arguments
- **THEN** the response includes the plugin-managed trivia job
- **AND** the response does NOT include user-created jobs (with or without a `plugin` field)

#### Scenario: Admin includes other users' jobs with includeOtherUsers

- **GIVEN** the caller has role `admin` or `owner`
- **AND** the registry contains a user-created job owned by a different user
- **WHEN** Claude calls `list_scheduled_messages` with `includeOtherUsers: true`
- **THEN** the response includes the other user's job
- **AND** the response includes the caller's own jobs
- **AND** the response includes all plugin-managed jobs

#### Scenario: Non-admin passing includeOtherUsers falls back to default scope

- **GIVEN** the caller has role below `admin`
- **WHEN** Claude calls `list_scheduled_messages` with `includeOtherUsers: true`
- **THEN** the response is identical to the default-scope response (caller's own + plugin-managed)
- **AND** the tool SHALL NOT return an error

#### Scenario: No scheduled messages

- **WHEN** no cron jobs match the filter
- **THEN** the tool returns an empty list with a descriptive message

### Requirement: cancel_scheduled_message Tool

The system SHALL provide a `cancel_scheduled_message` tool for deleting cron jobs.

#### Scenario: Cancel by ID

- **WHEN** Claude calls `cancel_scheduled_message` with a job `id`
- **THEN** the tool deletes the cron job
- **AND** returns confirmation

#### Scenario: Cancel own job

- **WHEN** a non-admin user cancels a job they created
- **THEN** the tool deletes the job

#### Scenario: Admin cancels any job

- **WHEN** an admin or owner cancels any job
- **THEN** the tool deletes the job regardless of creator

#### Scenario: Cancel non-owned job as non-admin

- **WHEN** a non-admin user attempts to cancel a job created by another user
- **THEN** the tool returns an error indicating insufficient permissions

#### Scenario: Cancel non-existent job

- **WHEN** Claude calls `cancel_scheduled_message` with an ID that does not exist
- **THEN** the tool returns an error indicating the job was not found

### Requirement: update_scheduled_message Supports skipConditions

The existing `update_scheduled_message` tool SHALL accept an optional `skipConditions` parameter that sets, replaces, or clears the stored value on the target cron job. Edit permissions SHALL match the existing `cancel_scheduled_message` rules: the job's creator OR an admin/owner may update `skipConditions`; other users are rejected.

#### Scenario: Update sets skipConditions

- **WHEN** Claude calls `update_scheduled_message` with a job `id` and a non-empty `skipConditions` string
- **AND** the calling user is the job's creator or an admin/owner
- **THEN** the tool updates the cron job's `skipConditions` field
- **AND** returns confirmation including the new value

#### Scenario: Update clears skipConditions

- **WHEN** Claude calls `update_scheduled_message` with `skipConditions: ""` (empty string)
- **AND** the calling user is the job's creator or an admin/owner
- **THEN** the tool removes the `skipConditions` field from the cron job
- **AND** returns confirmation that conditions were cleared

#### Scenario: Update leaves skipConditions unchanged

- **WHEN** Claude calls `update_scheduled_message` without `skipConditions` in the arguments
- **THEN** the stored field is left unchanged

#### Scenario: Update by non-creator non-admin is rejected

- **WHEN** a non-admin user attempts to update `skipConditions` on a job created by another user
- **THEN** the tool returns an error indicating insufficient permissions
- **AND** no change is persisted

#### Scenario: Update a non-existent job

- **WHEN** Claude calls `update_scheduled_message` with an `id` that does not match any cron job
- **THEN** the tool returns an error indicating the job was not found
- **AND** no job is created

### Requirement: get_scheduled_message_runs Surfaces Skip Outcome

The existing `get_scheduled_message_runs` tool SHALL return the `"skipped"` status on run entries (in addition to `"success"` and `"error"`).

#### Scenario: Runs tool returns skipped entries

- **WHEN** Claude calls `get_scheduled_message_runs` for a job whose history contains skipped runs
- **THEN** each such entry SHALL include `status: "skipped"` and no `responseTs`
- **AND** successful and failed entries remain unchanged

### Requirement: Staged Intent Storage

The system SHALL maintain a per-query Map of staged intents for reference resolution.

#### Scenario: Intent stored on action tool success

- **WHEN** an action tool validates successfully
- **THEN** the intent (type + validated parameters) is stored in a Map keyed by a generated ref ID
- **AND** the ref ID is returned to Claude

#### Scenario: Intent resolved by submit_response

- **WHEN** `submit_response` includes an action with a ref
- **THEN** the system resolves the ref from the staged intents Map
- **AND** attaches the validated data to the action for the button handler

#### Scenario: Intents serialized to session

- **WHEN** the query completes
- **THEN** staged intents referenced in the final `submit_response` are serialized into the session
- **AND** button handlers can resolve refs even after the query closure is garbage collected

### Requirement: stop_tracking Query Tool

The system SHALL provide a `stop_tracking` query tool that deactivates auto-respond tracking for a thread identified by a Slack message URL.

#### Scenario: Tool registered when Slack client available

- **WHEN** the tool server is built in query mode
- **AND** a Slack client is available in the context
- **THEN** the `stop_tracking` tool is registered for all roles

#### Scenario: Tool not registered in worker mode

- **WHEN** the tool server is built in worker mode
- **THEN** the `stop_tracking` tool is NOT registered

#### Scenario: Stop tracking by URL

- **WHEN** Claude calls `stop_tracking` with a `url` parameter containing a valid Slack message URL
- **THEN** the tool parses the URL to extract channel ID and thread timestamp
- **AND** calls `findSessionByThread(channelId, threadTs)` to locate the session
- **AND** sets `attentionLevel = "off"` on the session (disengaging from auto-respond)
- **AND** persists the updated session to disk
- **AND** returns `{ success: true, channel: channelId, thread_ts: threadTs, session_id: sessionId }`

#### Scenario: No session found

- **WHEN** Claude calls `stop_tracking` with a URL that does not correspond to a tracked thread
- **THEN** the tool returns an error: `"No tracked session found for that thread"`

#### Scenario: Invalid URL format

- **WHEN** Claude calls `stop_tracking` with a URL that does not match the Slack message URL pattern
- **THEN** the tool returns an error indicating invalid URL format

#### Scenario: Permission denied for non-admin

- **WHEN** a user calls `stop_tracking` targeting a session they did not create
- **AND** the user does not have admin or owner role
- **THEN** the tool returns an error: `"You can only stop tracking threads you started, or ask an admin"`

#### Scenario: Admin can stop any thread

- **WHEN** a user with admin or owner role calls `stop_tracking`
- **THEN** the tool sets `attentionLevel = "off"` regardless of who created the session

#### Scenario: Tool not registered without Slack client

- **WHEN** the tool server is built in query mode
- **AND** no Slack client is available in the context
- **THEN** the `stop_tracking` tool is NOT registered

#### Scenario: Already disengaged thread

- **WHEN** Claude calls `stop_tracking` on a thread where `attentionLevel` is already `"off"`
- **THEN** the tool returns success (idempotent)
- **AND** does not modify the session

### Requirement: find_changes Waiting and Freshness Reporting

The `find_changes` tool SHALL report, for each active change, whether the change is currently **waiting for execution capacity** versus actively progressing, plus a freshness signal. These fields SHALL be derived from active-change runtime state only, SHALL NOT reference worker-pool implementation details (queue depth, slot ids, quarantine, setup hashes), and SHALL be pool-model-agnostic.

#### Scenario: Claude answers progress questions

- **WHEN** a user asks "is my change running or parked?" or "is it making progress?"
- **THEN** Claude can answer from the waiting marker and the freshness signal

#### Scenario: Pool that never enqueues

- **WHEN** the pool model never enqueues acquires (disposable pool)
- **THEN** the waiting marker is simply never set

#### Scenario: Waiting change is flagged

- **WHEN** Claude calls `find_changes` and an active change has been enqueued by the pool and not yet handed a worker
- **THEN** the change's result entry includes `waiting: true`

#### Scenario: Running change is not flagged as waiting

- **WHEN** Claude calls `find_changes` and an active change has been handed a worker (or runs in a model that does not enqueue)
- **THEN** the change's result entry reports `waiting` as `false` (or omits it)

#### Scenario: Freshness fields reported

- **WHEN** Claude calls `find_changes`
- **THEN** each change entry includes `lastActivityAt` (ISO timestamp of the most recent status/PR update) and a derived `ageMs` (elapsed time since `startedAt`)

#### Scenario: No pool-internal fields leak

- **WHEN** Claude calls `find_changes`
- **THEN** the result entries do NOT include queue depth, queue position, worker/slot identifiers, quarantine state, or setup-version data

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
