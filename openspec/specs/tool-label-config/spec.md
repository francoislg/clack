# tool-label-config Specification

## Purpose

Configurable tool label mappings loaded from two-tier JSON config files, with template interpolation for dynamic labels and support for grouping, hiding, arg extraction, tool links, and default fallbacks.

## Requirements

### Requirement: Plugin Tool Mappings Keyed by Plugin Server Name

The tool-mapping loader SHALL expose each plugin's tool mappings under a `ResolvedToolMapping` entry keyed by the MCP server name the tool runs on: the plugin's inline server `<plugin>` for tools registered with `sdk.registerInlineTool`, and the group server `<plugin>_<key>` for tools registered through a group handle. Plugin mappings SHALL NOT be merged into the `clack` mapping.

#### Scenario: Single plugin produces its own mapping entry

- **WHEN** plugin `trivia` has registered inline tools with mappings via `sdk.registerInlineTool(..., mapping)`
- **AND** the tool-mapping loader runs
- **THEN** the loader produces a `ResolvedToolMapping` entry keyed by `trivia`
- **AND** each mapping entry's tool label applies to `mcp__trivia__<toolName>` invocations during streaming and task-card rendering
- **AND** the mappings of tools registered through the `trivia:rounds` handle are keyed by `trivia_rounds` and apply to `mcp__trivia_rounds__<toolName>` invocations
- **AND** no plugin tool mappings are inserted under the `clack` key

#### Scenario: Plugin file-based config overrides plugin-registered mappings

- **WHEN** `data/configuration/tool_mapping/trivia.json` exists
- **AND** plugin `trivia` also registers programmatic mappings via the SDK
- **THEN** the file-based config takes precedence for entries it defines (consistent with existing two-tier override behavior)
- **AND** programmatic mappings fill in for tools not covered by the file-based config

#### Scenario: Two-tier override applies to plugin config files

- **WHEN** both `data/default_configuration/tool_mapping/trivia.json` and `data/configuration/tool_mapping/trivia.json` exist
- **THEN** the user-override file fully replaces the default file for plugin `trivia` (per-file replacement, no merging — identical to core-server two-tier behavior)
- **AND** programmatic SDK mappings fill in only for tool names not covered by the effective (user-override) file

#### Scenario: Missing plugin config falls back to generic MCP label

- **WHEN** a plugin tool is invoked and no mapping exists for it (neither file-based nor programmatic)
- **THEN** the label falls back to the existing generic MCP label format `"Checking {ServerName}"` where `{ServerName}` is the plugin's server name with its first character uppercased
- **AND** for example, an unmapped tool on plugin `trivia` resolves to the label `"Checking Trivia"`

#### Scenario: Core `clack` mapping unaffected by plugin loading

- **WHEN** one or more plugins are loaded
- **THEN** the `clack` mapping entry contains only core-tool mappings
- **AND** loading or unloading plugins does not mutate the `clack` mapping

### Requirement: Tool Mapping Config File Format

The system SHALL load tool label mappings from JSON config files in `tool_mapping/` directories. Each file represents one MCP server (filename = server name, e.g., `github.json` for `mcp__github__*` tools). The special `_builtins.json` handles non-MCP tools with no `mcp__` prefix. Each config file SHALL support the fields `tools`, `default`, `hidden`, `conditionalHidden`, `group`, `maxDetails`, `groups`, and `argOptions`, validated against one schema shared with plugin connection mappings.

#### Scenario: Config field shapes

- **WHEN** a tool mapping config file is loaded
- **THEN** `tools` is `Record<string, string | { label: Localized; group?: string; itemDetail?: Localized; hidden?: boolean }>` — per-tool label templates; `default` is the fallback label template for tools not listed in `tools`; `hidden` is `string[]` — tool names excluded from task cards (label resolves to null)
- **AND** `Localized` is a plain string or a language map such as `{ "en": "...", "fr": "..." }`, resolved to the configured language, then `en`, then any present value
- **AND** `group` is the shorthand for single-group files — all tools share one group with this value as the title; `maxDetails` is an optional `number` that, when the file uses the `group` shorthand, caps the number of detail lines rendered for that group's task card
- **AND** `groups` is `Record<string, string | { title: string; maxDetails?: number }>` — group key to display title mapping for multi-group files, whose values may be a plain title string (legacy form) or an object carrying a per-group `maxDetails` override
- **AND** `argOptions` is `Record<string, { from?: string; pattern?: string; truncate?: number }>` — virtual args derived from real args via aliasing or regex extraction, and per-arg truncation
- **AND** `conditionalHidden` is `Array<{ tool: string; arg: string; pattern: string }>` — a call to `tool` is hidden when `arg` matches `pattern`

#### Scenario: Simple config with static labels

- **WHEN** a config file contains `{ "tools": { "get_items": "Reading items" } }`
- **THEN** the tool `get_items` for that server SHALL resolve to label "Reading items"

#### Scenario: Config with template labels

- **WHEN** a config file contains `{ "tools": { "create_item": "Creating item on {board_id}" } }`
- **AND** the tool is called with args `{ "board_id": "my-board" }`
- **THEN** the tool SHALL resolve to label "Creating item on my-board"

#### Scenario: Config with object-form tool entry

- **WHEN** a tool entry is `{ "label": "Reading {file_path|file}", "group": "search", "itemDetail": "{file_path|file}" }`
- **THEN** the label, group assignment, and item detail SHALL all be resolved from this entry

#### Scenario: Config with default fallback

- **WHEN** a config file has `"default": "Checking Monday"` and a tool is called that is not listed in `tools`
- **THEN** the tool SHALL resolve to "Checking Monday"

#### Scenario: Config with hidden tools

- **WHEN** a config file has `"hidden": ["submit_response"]` and `submit_response` is called
- **THEN** the label SHALL resolve to null (excluded from task cards)

#### Scenario: Tool entry hidden flag

- **WHEN** a tool entry is `{ "label": "Reading X", "hidden": true }`
- **THEN** that tool's label SHALL resolve to null, the same as listing it in the file-level `hidden` array

#### Scenario: Conditional hiding on a matching arg

- **WHEN** a config has `"conditionalHidden": [{ "tool": "Read", "arg": "file_path", "pattern": "^secrets/" }]`
- **AND** `Read` is called with `{ "file_path": "secrets/foo" }`
- **THEN** the label SHALL resolve to null

#### Scenario: Conditional hiding on a non-matching arg

- **WHEN** the same rule applies and `Read` is called with `{ "file_path": "src/foo.ts" }`
- **THEN** the label SHALL resolve through the tool's entry as usual

#### Scenario: File-level group shorthand

- **WHEN** a config file has `"group": "Checking GitHub"` and no per-tool group assignments
- **THEN** all tools in that file SHALL share one group with title "Checking GitHub"

#### Scenario: Multi-group config with groups map (string form)

- **WHEN** a config file has `"groups": { "search": "Searching codebase", "edit": "Editing files" }` and tool entries reference these keys
- **THEN** each tool SHALL be assigned to the group matching its `group` field, with the title from `groups`

#### Scenario: Multi-group config with object form values

- **WHEN** a config file has `"groups": { "search": "Searching codebase", "commands": { "title": "Running commands", "maxDetails": 10 } }`
- **THEN** the `commands` group SHALL resolve to title "Running commands" and the loader SHALL record a `maxDetails` override of `10` for that group key
- **AND** the `search` group (plain string form) SHALL resolve to title "Searching codebase" with no per-group `maxDetails` override

#### Scenario: File-level group with sibling maxDetails

- **WHEN** a config file has `"group": "Checking GitHub"` and `"maxDetails": 3`
- **THEN** the file-level group SHALL resolve with title "Checking GitHub" and a `maxDetails` override of `3`

#### Scenario: Clack find_emoji tool label

- **WHEN** the `find_emoji` tool is called with args `{ "query": "party" }`
- **THEN** the tool SHALL resolve to label `Looking up emoji "party"` via the `clack.json` config

#### Scenario: Unknown keys in a file are ignored

- **WHEN** a config file carries a top-level key the format does not define
- **THEN** the file SHALL load with that key ignored

### Requirement: Two-Tier Config Loading

The system SHALL load tool mapping configs from two directories with user configs overriding shipped defaults. Override granularity is per-file (full replacement, no merging).

#### Scenario: Default config only

- **WHEN** `data/default_configuration/tool_mapping/github.json` exists
- **AND** no `data/configuration/tool_mapping/github.json` exists
- **THEN** the system SHALL use the default config for GitHub tools

#### Scenario: User override replaces default

- **WHEN** both `data/default_configuration/tool_mapping/github.json` and `data/configuration/tool_mapping/github.json` exist
- **THEN** the system SHALL use only the user config for GitHub tools (no merging with default)

#### Scenario: User adds new server config

- **WHEN** `data/configuration/tool_mapping/monday.json` exists with no corresponding default
- **THEN** the system SHALL load and use the user config for Monday tools

#### Scenario: No config for a server

- **WHEN** no config file exists for a given MCP server
- **THEN** the system SHALL fall back to the generic MCP label: "Checking {ServerName}" (capitalized server name)

#### Scenario: Malformed config file skipped

- **WHEN** a config file contains invalid JSON or does not match the expected schema
- **THEN** the system SHALL log a warning and skip that file
- **AND** tools for that server SHALL fall back to the generic MCP label

### Requirement: Template Interpolation

The system SHALL support `{argName}` template interpolation in label strings with `|`-separated fallback chains.

#### Scenario: Simple arg substitution

- **WHEN** a template is `"Reading {file_path}"` and args contain `{ "file_path": "/a/b/c.ts" }`
- **THEN** the result SHALL be "Reading b/c.ts" (path shortened to last 2 segments)

#### Scenario: Fallback chain with missing args

- **WHEN** a template is `"{description|command|Running command}"` and args contain `{ "command": "npm test" }`
- **THEN** the result SHALL be "npm test" (first arg missing, second arg found)

#### Scenario: Literal fallback at end of chain

- **WHEN** a template is `"{description|command|Running command}"` and args is empty
- **THEN** the result SHALL be "Running command" (all arg lookups miss, literal used)

#### Scenario: Empty string args treated as missing

- **WHEN** a template is `"{description|fallback text}"` and args contain `{ "description": "" }`
- **THEN** the system SHALL skip the empty value and try the next segment ("fallback text")
- **AND** single-word `\w+` segments are always attempted as arg lookups first; the last `\w+` segment in a multi-segment chain is used as a literal if the arg lookup fails

#### Scenario: Only word characters recognized as arg names

- **WHEN** a template segment matches `\w+`
- **THEN** it SHALL be treated as an arg name lookup
- **WHEN** a segment contains non-word characters (spaces, punctuation)
- **THEN** it SHALL be treated as a literal string

### Requirement: Label Sanitization

The system SHALL sanitize interpolated arg values to prevent Slack formatting injection and enforce length limits.

#### Scenario: Strip dangerous characters

- **WHEN** an arg value contains `<`, `>`, `@`, `!`, or newline characters
- **THEN** those characters SHALL be stripped from the interpolated value

#### Scenario: Truncate long arg values

- **WHEN** an arg value exceeds 40 characters
- **THEN** it SHALL be truncated to 40 characters total (39 characters + ellipsis)

#### Scenario: Shorten paths

- **WHEN** an interpolated arg value contains `/` and has more than 2 path segments
- **THEN** it SHALL be shortened to the last 2 path segments

#### Scenario: Truncate final label

- **WHEN** the fully interpolated label exceeds 80 characters
- **THEN** it SHALL be truncated to 80 characters total (79 characters + ellipsis)

### Requirement: Config Caching and Invalidation

The system SHALL cache loaded tool mapping configs and invalidate the cache when MCP configuration changes.

#### Scenario: Configs cached after first load

- **WHEN** tool mappings are loaded for the first time
- **THEN** the result SHALL be cached in memory
- **AND** subsequent calls SHALL return the cached result without re-reading files

#### Scenario: Cache invalidated on MCP reset

- **WHEN** `resetMcpCache()` is called (triggered by `mcp.json` or `.env` changes)
- **THEN** the tool mapping cache SHALL also be invalidated
- **AND** the next tool label lookup SHALL reload configs from disk

### Requirement: Group Resolution

The system SHALL resolve tool group information from config, supporting both file-level group shorthand and per-tool group assignments. The resolved `ToolGroupInfo` SHALL include a `maxDetails` value derived from the layered config (per-group override → global config → built-in default).

#### Scenario: Per-tool group with itemDetail

- **WHEN** a tool entry has `{ "label": "Reading {file_path|file}", "group": "search", "itemDetail": "{file_path|file}" }`
- **AND** the config has `"groups": { "search": "Searching codebase" }`
- **THEN** `getToolGroup()` SHALL return `{ key: "search", title: "Searching codebase", itemDetail: "<interpolated itemDetail>", maxDetails: <resolved cap> }`

#### Scenario: Per-tool group without itemDetail defaults to label

- **WHEN** a tool entry has a `group` but no `itemDetail`
- **THEN** `getToolGroup()` SHALL use the full interpolated label as the `itemDetail`

#### Scenario: File-level group applies to all tools

- **WHEN** a config has `"group": "Checking GitHub"` (file-level) and a tool has no per-tool group
- **THEN** `getToolGroup()` SHALL return a group with the filename as the key and "Checking GitHub" as the title

#### Scenario: No group configured

- **WHEN** a tool has no per-tool group and the config has no file-level group
- **THEN** `getToolGroup()` SHALL return null

#### Scenario: maxDetails resolution prefers per-group override

- **WHEN** the mapping config defines `"groups": { "commands": { "title": "Running commands", "maxDetails": 10 } }`
- **AND** the global config has `"taskCards": { "maxDetailsPerGroup": 5 }`
- **THEN** `getToolGroup()` SHALL return `maxDetails: 10` for tools in the `commands` group

#### Scenario: maxDetails falls back to global config when no per-group override

- **WHEN** the mapping config defines `"groups": { "search": "Searching codebase" }` (plain string, no override)
- **AND** the global config has `"taskCards": { "maxDetailsPerGroup": 8 }`
- **THEN** `getToolGroup()` SHALL return `maxDetails: 8` for tools in the `search` group

#### Scenario: maxDetails falls back to built-in default of 5 when no config sets it

- **WHEN** neither the mapping config nor the global config sets a cap for the group
- **THEN** `getToolGroup()` SHALL return `maxDetails: 5`

### Requirement: Global Task Card Rendering Config

The system SHALL load an optional `taskCards` section from `data/config.json` with a `maxDetailsPerGroup: number` field that sets the default cap on detail lines rendered per grouped tool task card. This default applies to every group that does not specify its own `maxDetails` override in a tool mapping file.

#### Scenario: Global default applies when no per-group override exists

- **WHEN** `data/config.json` contains `"taskCards": { "maxDetailsPerGroup": 8 }`
- **AND** a mapping file declares `"groups": { "search": "Searching codebase" }` with no override
- **THEN** every group key without an explicit `maxDetails` SHALL resolve to a cap of `8`

#### Scenario: Built-in fallback applies when taskCards section is absent

- **WHEN** `data/config.json` does not contain a `taskCards` section
- **AND** no per-group `maxDetails` is configured
- **THEN** the resolved cap SHALL be `5`

#### Scenario: Built-in fallback applies when only maxDetailsPerGroup field is absent

- **WHEN** `data/config.json` contains `"taskCards": {}` (section present, field absent)
- **AND** no per-group `maxDetails` is configured
- **THEN** the resolved cap SHALL be `5`

#### Scenario: maxDetailsPerGroup of 0 is a valid value

- **WHEN** `data/config.json` contains `"taskCards": { "maxDetailsPerGroup": 0 }`
- **THEN** the resolved cap SHALL be `0` (no detail lines rendered for groups using this default)

#### Scenario: Negative or non-numeric values are rejected

- **WHEN** `data/config.json` contains `"taskCards": { "maxDetailsPerGroup": -1 }` or a non-number value
- **THEN** the loader SHALL log a warning and fall back to the built-in default of `5`

### Requirement: Arg Extraction

The system SHALL support an `argOptions` block in config files that derives virtual args from real args and caps per-arg length. Extractors run before template interpolation. Real args always take precedence over extracted values. An entry MAY set `truncate` without `from`, which caps an existing arg's interpolated length and derives nothing.

#### Scenario: Truncation without extraction

- **WHEN** a config has `"argOptions": { "description": { "truncate": 10 } }`
- **AND** the tool is called with `{ "description": "a very long description" }`
- **THEN** the interpolated `{description}` SHALL be at most 10 characters, ending with an ellipsis

#### Scenario: Regex extraction from a URL arg

- **WHEN** a config has `"argOptions": { "issueId": { "from": "issueUrl", "pattern": "/issues/(\\d+)" } }`
- **AND** the tool is called with `{ "issueUrl": "https://org.sentry.io/issues/1234567890/" }`
- **THEN** the virtual arg `issueId` SHALL be set to `"1234567890"` (capture group 1)
- **AND** templates referencing `{issueId}` SHALL resolve to `"1234567890"`

#### Scenario: Aliasing a nested arg without regex

- **WHEN** a config has `"argOptions": { "id": { "from": "params.path_id" } }`
- **AND** the tool is called with `{ "params": { "path_id": "my-gate" } }`
- **THEN** the virtual arg `id` SHALL be set to `"my-gate"`

#### Scenario: Real args take precedence over extracted values

- **WHEN** an extractor defines `"issueId"` extracted from `"issueUrl"`
- **AND** the tool args already contain `{ "issueId": "real-id" }`
- **THEN** the real `issueId` value SHALL be used, and the extractor SHALL NOT override it

#### Scenario: Extraction skipped when source is missing

- **WHEN** an extractor references a source arg that is not present in the tool args
- **THEN** the virtual arg SHALL not be created
- **AND** template interpolation SHALL proceed without it (falling through to next segment or literal)

#### Scenario: Extraction skipped when regex doesn't match

- **WHEN** an extractor's regex pattern does not match the source arg value
- **THEN** the virtual arg SHALL not be created

### Requirement: Dot-Notation Arg Access

The system SHALL support dot-notated arg paths in template placeholders for accessing nested arg values.

#### Scenario: Nested arg access

- **WHEN** a template contains `{params.path_id}` and args are `{ "params": { "path_id": "value" } }`
- **THEN** the system SHALL traverse the nested structure and resolve to `"value"`

#### Scenario: Missing intermediate key

- **WHEN** a template contains `{params.path_id}` and args are `{ "params": {} }`
- **THEN** the lookup SHALL fail gracefully and try the next fallback segment

### Requirement: Per-Tool Args Enricher Hook

The tool-mapping loader SHALL expose a process-global registry that lets call-site code register a synchronous arg-enricher function for a fully-qualified MCP tool name (e.g. `"mcp__clack__cancel_scheduled_message"`). Registered enrichers SHALL run on the tool's args before `applyArgConfigs` interpolates the label template, surfacing synthetic args (e.g. `name` looked up from external state by `id`) that Claude did not directly pass to the tool.

#### Scenario: Registered enricher augments args before interpolation

- **GIVEN** an enricher registered for `"mcp__clack__cancel_scheduled_message"` that returns `{ ...args, name: "Morning roundup" }` when `args.id` matches a known job
- **AND** the label template is `"Cancelling scheduled message {name|id}"`
- **WHEN** the tool fires with `{ id: "abc123" }`
- **THEN** the rendered label is `"Cancelling scheduled message Morning roundup"`

#### Scenario: Enricher with no match preserves fallback chain

- **GIVEN** an enricher registered for `"mcp__clack__cancel_scheduled_message"` that returns `args` unchanged when no job matches
- **AND** the label template is `"Cancelling scheduled message {name|id}"`
- **WHEN** the tool fires with `{ id: "unknown" }`
- **THEN** the rendered label is `"Cancelling scheduled message unknown"` (the `{name|id}` fallback resolves to `id`)

#### Scenario: Throwing enricher does not crash label rendering

- **GIVEN** an enricher registered for `"mcp__foo__bar"` that throws on any input
- **WHEN** the tool fires with any args
- **THEN** the label is generated from the un-enriched args
- **AND** a warning is logged
- **AND** label generation does not crash

#### Scenario: clearArgEnrichers resets the registry

- **GIVEN** an enricher registered for `"mcp__foo__bar"`
- **WHEN** `clearArgEnrichers()` is called
- **AND** the tool fires
- **THEN** the args reach the interpolator unchanged
- **AND** `clearArgEnrichers()` is a test-only escape hatch for resetting the registry between unit tests

### Requirement: Arg Enricher Hook Properties

Enricher functions SHALL be synchronous, with the signature `(args: ToolArgs) => ToolArgs`, and SHALL NOT perform async I/O. Multiple enrichers MAY be registered for the same tool name and SHALL run in registration order, each receiving the output of the previous one. Registering the same function for the same tool name twice SHALL produce a single registration.

#### Scenario: Multiple enrichers compose in registration order

- **GIVEN** two enrichers registered for `"mcp__clack__cancel_scheduled_message"`: the first adds `{ name }`, the second adds `{ extra }`
- **WHEN** the tool fires with `{ id: "abc" }`
- **THEN** the args passed to label interpolation contain both `name` and `extra`

#### Scenario: Duplicate registration is idempotent

- **GIVEN** the same enricher function registered twice for the same tool name
- **WHEN** the tool fires
- **THEN** the enricher runs once

### Requirement: Plugin Mappings for Connection-Bound Servers

A plugin SHALL be able to register one tool mapping per connection feature it owns, in the tool-mapping config format. The loader SHALL apply it to every `data/mcp.json` server whose `connection` is `<plugin>:<featureKey>`, keyed under that server's name. A mapping SHALL never apply to a server bound to another plugin's feature, and a feature with no bound server SHALL leave its mapping unused.

#### Scenario: Mapping labels the bound server's tools

- **WHEN** plugin `acme` registers a mapping for feature `admin` with `"tools": { "org_health": "Reading health of organization {orgId}" }`
- **AND** `data/mcp.json` declares server `acme-admin` with `connection: "acme:admin"`
- **THEN** a call to `mcp__acme-admin__org_health` with `{ "orgId": "42" }` resolves to label "Reading health of organization 42"

#### Scenario: Default covers tools the mapping does not list

- **WHEN** the registered mapping has `"default": "Checking Acme"` and no entry for `licences_list`
- **THEN** a call to `mcp__acme-admin__licences_list` resolves to "Checking Acme"

#### Scenario: Several servers bound to one feature share the mapping

- **WHEN** servers `acme-admin` and `acme-admin-preview` both declare `connection: "acme:admin"`
- **THEN** the mapping applies to both servers' tools

#### Scenario: Another plugin's feature is never labelled

- **WHEN** plugin `other` registers a mapping for feature `admin`
- **AND** the only bound server declares `connection: "acme:admin"`
- **THEN** the mapping of `other` does not apply to that server

#### Scenario: Feature with no bound server

- **WHEN** plugin `acme` registers a mapping for feature `reports`
- **AND** no `data/mcp.json` server declares `connection: "acme:reports"`
- **THEN** no mapping key is added for that registration

#### Scenario: Server-name override reuses the mapping

- **WHEN** `config.mcpServers.acme-staging.toolMapping` is `{ "name": "acme-admin", "label": "staging" }`
- **THEN** tools of `acme-staging` resolve through the mapping keyed under `acme-admin`
- **AND** a tool resolved through the mapping's `default` carries the `(staging)` suffix

#### Scenario: Plugin reload replaces its mappings

- **WHEN** a plugin is reloaded and no longer registers a connection mapping
- **THEN** its bound servers fall back to file-based or generic labels

### Requirement: Connection Mapping Registration Validation

Registering a connection mapping SHALL validate it against the tool-mapping format, SHALL require a non-empty `default`, and SHALL reject unknown keys. An invalid mapping or a second mapping for the same feature SHALL be refused with an error result naming the feature and the problem, and SHALL never throw or block plugin loading.

#### Scenario: Missing default is refused

- **WHEN** a plugin registers a mapping for feature `admin` with `tools` but no `default`
- **THEN** the registration returns an error result naming `admin` and `default`
- **AND** no mapping is recorded for that feature

#### Scenario: Unknown key is refused

- **WHEN** a plugin registers a mapping with a top-level key `labels`
- **THEN** the registration returns an error result naming the unknown key

#### Scenario: Duplicate registration is refused

- **WHEN** a plugin registers a second mapping for a feature that already has one
- **THEN** the second registration returns an error result and the first mapping stays in effect

#### Scenario: Re-registration after a reload is accepted

- **WHEN** a plugin is reloaded and registers a mapping for a feature it had mapped before the reload
- **THEN** the registration returns an ok result and the new mapping applies

#### Scenario: Valid mapping is accepted

- **WHEN** a plugin registers `{ "default": "Checking Acme", "group": "Checking Acme" }` for feature `admin`
- **THEN** the registration returns an ok result

### Requirement: File Mappings Take Precedence over Connection Mappings

When a tool-mapping file exists for a connection-bound server's name, at either tier, the effective file SHALL replace the plugin's connection mapping for that server whole, with no merging. When a plugin's own SDK-tool mappings and a connection mapping resolve to the same key, the SDK-tool mappings SHALL be kept and the conflict SHALL be logged as a warning.

#### Scenario: Operator file replaces the plugin mapping

- **WHEN** plugin `acme` registers a connection mapping for the feature bound to server `acme-admin`
- **AND** `data/configuration/tool_mapping/acme-admin.json` exists
- **THEN** tools of `acme-admin` resolve only through that file
- **AND** tools the file does not list do not fall back to the plugin mapping

#### Scenario: Key collision with plugin SDK tools

- **WHEN** plugin `acme` registers SDK tools on its default server `acme`
- **AND** an `mcp.json` server named `acme` is bound to an `acme` feature with a registered connection mapping
- **THEN** the loader keeps the SDK-tool mappings under `acme` and logs a warning naming the server

### Requirement: Missing Connection-Server Mapping Notice

At boot, at every soft restart and on every `data/mcp.json` reload, the system SHALL check each connection-bound server for a mapping from its plugin or from a tool-mapping file. Each server without one SHALL be reported to the owner by DM once per process, naming the server and its connection. The check SHALL warn only and SHALL never block boot or the server's use.

#### Scenario: Unmapped server is reported

- **WHEN** `data/mcp.json` declares server `acme-admin` with `connection: "acme:admin"`
- **AND** neither plugin `acme` nor any tool-mapping file provides a mapping for it
- **THEN** the owner receives a DM naming `acme-admin` and `acme:admin`
- **AND** the server stays attachable

#### Scenario: Mapped server is not reported

- **WHEN** plugin `acme` registers a connection mapping for feature `admin`
- **THEN** no notice is sent for `acme-admin`

#### Scenario: Report is not repeated on reload

- **WHEN** `acme-admin` was already reported and `data/mcp.json` reloads with it still unmapped
- **THEN** no second DM is sent

#### Scenario: Regressed server is reported again

- **WHEN** `acme-admin` was mapped at one check and is unmapped at a later check
- **THEN** the owner receives a DM for it at that later check
