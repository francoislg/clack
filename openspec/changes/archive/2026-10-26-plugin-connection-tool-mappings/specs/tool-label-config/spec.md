## ADDED Requirements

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

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Config-Driven Tool Links

**Reason**: The loader reads no `link` field; labels carry Slack mrkdwn links (`<url|text>`) directly in their templates.
**Migration**: Write the link into the label template, e.g. `"Reading <https://example.com/issues/{id}|issue {id}>"`.
