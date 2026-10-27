# Spec Delta

## ADDED Requirements

### Requirement: ClackSdk Registers Inline Tools

The `ClackSdk` interface SHALL include `registerInlineTool(minRole, toolDefinition, mappingOrOptions?)`. It SHALL bind the tool to the plugin's inline server, named after the plugin (`mcp__<pluginName>__<tool>`), which is assembled into every query turn that holds at least one of its tools after gating.

#### Scenario: Inline tool is always assembled

- **WHEN** a plugin calls `sdk.registerInlineTool("member", findGifTool, "Finding a GIF")`
- **AND** a `member` session starts with no attached integrations
- **THEN** `mcp__<pluginName>__find_gif` is in the turn's tool list

### Requirement: ClackSdk Registers On-Demand Tool Groups

The `ClackSdk` interface SHALL include `registerToolGroup(name, { description })`, returning a group handle with `registerTool(minRole, toolDefinition, mappingOrOptions?)` and `addInstruction(role, filename, content)`. The group's public name SHALL be `<pluginName>:<name>` and its tools SHALL appear at `mcp__<pluginName>_<name>__<tool>`. `description` SHALL be required and non-empty.

#### Scenario: Group handle binds tools and instructions

- **WHEN** a plugin calls `const m = sdk.registerToolGroup("management", { description: "Manage trivia games" })`
- **AND** calls `m.registerTool("admin", upsertGameTool, label)` and `m.addInstruction("admin", "manage", text)`
- **THEN** `upsert_game` is served at `mcp__trivia_management__upsert_game` once `trivia:management` loads
- **AND** the instruction is keyed to the `trivia:management` topic

#### Scenario: Group names are validated

- **WHEN** a plugin calls `registerToolGroup` with an empty name, a name containing `:`, or a name it already registered
- **THEN** the call throws and no group is registered

### Requirement: ClackSdk Registers Cron-Only Tool Groups

The `ClackSdk` interface SHALL include `registerCronToolGroup(name)`, returning a group handle with the same `registerTool` and `addInstruction` members and no description. Its public name and tool names SHALL follow the on-demand group rules. It SHALL be loadable only through a cron spec's `toolGroups`.

#### Scenario: Cron group handle is usable in a spec

- **WHEN** a plugin calls `const rounds = sdk.registerCronToolGroup("rounds")` and registers `post_questions` on it
- **AND** reconciles a spec with `toolGroups: [rounds]`
- **THEN** that spec's fires start with `mcp__trivia_rounds__post_questions` loaded

#### Scenario: A cron group no spec names

- **WHEN** a plugin finishes init having registered a cron group that none of its reconciled specs names
- **THEN** the plugin's load result carries an error naming the group

### Requirement: ClackSdk Instruction Surfaces

The `ClackSdk` interface SHALL include `addInlineInstruction(role, filename, content)`, which adds a baseline instruction loaded on every turn, and `addPluginInstruction(role, filename, content)`, which adds an instruction to the plugin's implicit topic. Group instructions SHALL be added through the group handle. Filenames SHALL be prefixed `<pluginName>__` as virtual defaults.

#### Scenario: Plugin instruction follows the plugin topic

- **WHEN** a plugin calls `sdk.addPluginInstruction("user", "persona", text)`
- **THEN** the text loads only on turns where the plugin's topic is active

#### Scenario: Inline instruction loads every turn

- **WHEN** a plugin calls `sdk.addInlineInstruction("user", "usage", text)`
- **THEN** the text is part of every `user`-tier turn's baseline

## MODIFIED Requirements

### Requirement: Per-Plugin MCP Server Namespace

Each loaded Clack plugin SHALL be exposed to Claude as its own in-process MCP server, named after the plugin. Plugin tools SHALL NOT share the `clack` core MCP server.

#### Scenario: Plugin owns its own MCP server

- **WHEN** a plugin named `trivia` registers tools via `sdk.registerInlineTool(...)`
- **THEN** during query tool assembly the system creates a dedicated `createSdkMcpServer({ name: "trivia", ... })` containing only that plugin's inline tools
- **AND** Claude sees those tools as `mcp__trivia__<toolName>`
- **AND** no plugin tool appears under the `mcp__clack__` prefix

#### Scenario: Multiple plugins each get their own server

- **WHEN** two plugins `trivia` and `weather` are both loaded
- **THEN** the tool assembly produces two plugin MCP servers (`trivia`, `weather`) in addition to the `clack` core server
- **AND** tools in one plugin's server cannot collide by name with tools in another plugin's server

#### Scenario: Plugin name `clack` is reserved

- **WHEN** a plugin declares its name as `clack` in the built-in registry
- **THEN** the system logs a warning
- **AND** skips loading that plugin
- **AND** does not overwrite the core `clack` MCP server

### Requirement: Plugin Tool Mapping Supports Hidden Flag

The `ToolEntryObject` form of a plugin tool mapping SHALL support an optional `hidden: boolean` field. When `true`, the tool's invocations SHALL be suppressed from the Slack streaming task-card UI while still executing server-side normally.

This SHALL be plumbed into the existing streaming hidden-tools mechanism: tools whose mapping specifies `hidden: true` are merged into the resolved hidden list at tool-mapping load time.

#### Scenario: Plugin registers a hidden tool

- **WHEN** a plugin calls `sdk.registerInlineTool("member", toolDef, { label: "…", hidden: true })` or the same on a group handle
- **THEN** the tool is registered and callable
- **AND** invocations of the tool do not render a task card in the Slack streaming UI

#### Scenario: Hidden flag is optional

- **WHEN** a plugin calls `sdk.registerInlineTool("member", toolDef, "Some label")` or passes an object without `hidden`
- **THEN** the tool behaves as a visible tool

#### Scenario: Hidden tool still records a ToolCallRecorder entry

- **WHEN** a hidden tool is invoked
- **THEN** the session's `ToolCallRecorder` still captures the call
- **AND** the entry is available via session-transcript tools such as `find_sessions`

### Requirement: Plugin Contract

A Clack plugin SHALL be a function that receives a `ClackSdk` instance and uses it to register instructions and tools.

#### Scenario: Plugin function signature
- **WHEN** a plugin is defined
- **THEN** it is an async function accepting a single `ClackSdk` parameter
- **AND** it returns `Promise<void>`

#### Scenario: Plugin registers instructions
- **WHEN** a plugin function is called with an SDK instance
- **THEN** the plugin MAY call `sdk.addInlineInstruction`, `sdk.addPluginInstruction` or a group handle's `addInstruction` one or more times
- **AND** each call declares a virtual instruction file for the given role tier

#### Scenario: Plugin registers tools
- **WHEN** a plugin function is called with an SDK instance
- **THEN** the plugin MAY call `sdk.registerInlineTool(minRole, toolDefinition)` or a group handle's `registerTool(minRole, toolDefinition)` one or more times
- **AND** each call declares a tool with a minimum role requirement and exactly one loading bucket

### Requirement: Plugin MCP Server Membership Gating

The system SHALL assemble a plugin group's server into a turn's baseline only when the group is in `session.attachedIntegrations`, in the turn's pre-attached topics, or (for any group) named by the turn's cron spec `toolGroups`. Every group server SHALL be registered with `McpServerManager`; only on-demand groups SHALL be attachable mid-session. The per-tool role gate SHALL still apply.

#### Scenario: On-demand server's tools are absent from the baseline when not attached

- **GIVEN** a plugin registers `const m = sdk.registerToolGroup("management", { description: "..." })` and binds tool `foo` via `m.registerTool(...)`
- **AND** an admin session has `attachedIntegrations: []`
- **WHEN** the tool server assembles the catalog
- **THEN** `mcp__<pluginName>_management__foo` is NOT in the returned tool names
- **AND** the group's SDK config IS registered with `McpServerManager` so that `attach_integration` can attach it mid-session

#### Scenario: On-demand server's tools are present in the baseline when attached at session start (resume)

- **GIVEN** the same plugin registration
- **AND** an admin session has `attachedIntegrations: ["<pluginName>:management"]`
- **WHEN** the tool server assembles the catalog
- **THEN** `mcp__<pluginName>_management__foo` IS in the returned tool names
- **AND** the group's SDK config IS in the assembled `mcpServers` map

#### Scenario: Default server is always assembled

- **GIVEN** a plugin registers tool `bar` via `sdk.registerInlineTool(...)`
- **AND** an admin session has `attachedIntegrations: []`
- **WHEN** the tool server assembles the catalog
- **THEN** `mcp__<pluginName>__bar` IS in the returned tool names

#### Scenario: Role gate still applies independently of server membership

- **GIVEN** a plugin registers an admin-only tool `foo` in group `<pluginName>:management`
- **AND** a `dev`-role session has `attachedIntegrations: ["<pluginName>:management"]`
- **WHEN** the tool server assembles the catalog
- **THEN** the tool is absent (the role gate fails even though the group is attached)

#### Scenario: A cron group is never attachable mid-session

- **GIVEN** a plugin registers cron group `rounds`
- **WHEN** an interactive turn calls `attach_integration("<pluginName>:rounds")`
- **THEN** the group does not load

### Requirement: ClackSdk Interface

The system SHALL provide a `ClackSdk` interface with methods for instruction registration, tool registration in a loading bucket, scoped file I/O, and tool group declaration.

#### Scenario: addInstruction method
- **WHEN** a plugin calls `sdk.addInlineInstruction("user", "instructions", content)`
- **THEN** the SDK stores the content as a virtual default file
- **AND** the filename is automatically prefixed with the plugin name and double underscore (e.g., `trivia__instructions.md`)
- **AND** the plugin does not need to know about the prefix convention

#### Scenario: registerTool method (shorthand into the default server)
- **WHEN** a plugin calls `sdk.registerInlineTool("dev", toolDefinition, mapping)`
- **THEN** the SDK records the tool with its minimum role requirement
- **AND** the tool is bound to the plugin's inline server
- **AND** the tool is only included in queries where the user's role meets or exceeds the minimum
- **AND** the tool is present in the catalog regardless of `session.attachedIntegrations`

#### Scenario: No unbucketed registration
- **WHEN** a plugin is compiled against the SDK types
- **THEN** the SDK exposes no tool registration that names no loading bucket and no `mcpServer` property

#### Scenario: readFile method scoped to plugin data directory
- **WHEN** a plugin calls `sdk.readFile("scores.json")`
- **THEN** the SDK resolves the path to `data/plugins/{pluginName}/scores.json`
- **AND** returns the file content as a string, or `null` if the file does not exist

#### Scenario: writeFile method scoped to plugin data directory
- **WHEN** a plugin calls `sdk.writeFile("scores.json", content)`
- **THEN** the SDK writes the content to `data/plugins/{pluginName}/scores.json`
- **AND** creates the plugin data directory if it does not exist

#### Scenario: Path traversal rejected
- **WHEN** a plugin calls `sdk.readFile("../other-plugin/data.json")`
- **THEN** the SDK rejects the call with an error
- **AND** does not access files outside the plugin's data directory

## REMOVED Requirements

### Requirement: ClackSdk Exposes Implicit Default MCP Server

**Reason**: An implicit always-on server made "loaded on every turn" the default for any tool registered without thought.

**Migration**: Call `sdk.registerInlineTool(...)` for tools that belong on every turn, or register them on a group handle from `registerToolGroup` / `registerCronToolGroup`.

### Requirement: ClackSdk Exposes `registerMcpServer` Returning a Handle

**Reason**: Replaced by `registerToolGroup` (on-demand, description required) and `registerCronToolGroup` (cron-only); `autoload: true` duplicated inline registration.

**Migration**: Replace `sdk.registerMcpServer(name, { autoload: false, description })` with `sdk.registerToolGroup(name, { description })`, and its handle's `addTopicInstruction` with `addInstruction`.
