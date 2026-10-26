# Proposal

## Why

A connection-bound MCP server (a `data/mcp.json` remote entry with `connection: "<plugin>:<feature>"`) belongs to the plugin that declares the feature. Its task-card labels can come only from a `tool_mapping/<server>.json` file on the host, so a plugin kept in its own repository cannot ship them, and its tools show the generic "Checking <Server>" label. Nothing tells the owner when such a server has no labels.

## What Changes

- New plugin SDK member `sdk.registerConnectionToolMappings(featureKey, mapping)`. The mapping uses the tool-mapping file format with a required `default`. It labels every `mcp.json` server whose `connection` is `<plugin>:<featureKey>`, keyed under that server's name. A plugin can label only servers bound to its own features.
- One zod schema for the tool-mapping format. Registration parses with it and returns a `RegistrationResult` error for a bad mapping. Tool-mapping files parse with it too, and a file that does not match is warned about and skipped.
- A tool-mapping file for the server's name, at either tier, replaces the plugin's mapping whole.
- Owner notice at boot, soft restart and `mcp.json` reload for each connection-bound server that has no mapping from its plugin or a file. It warns and never blocks.
- The tool-label-config spec's file-format requirements describe the fields the loader reads (`argOptions`, `conditionalHidden`, `hidden` on a tool entry). Arg extraction is specified under its real field, `argOptions` (which also carries `truncate`), in place of an `extract` block. The `link` tool field, which the loader does not read, is removed from the spec.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tool-label-config`: adds plugin connection-server mappings, schema validation of the mapping format, and the missing-mapping owner notice; corrects the config file format and arg-extraction requirements, and removes the tool-link requirement.

## Impact

- `src/streaming/toolMappingLoader.ts` (schema, connection-server mappings), a new schema module and a new coverage-check module under `src/streaming/`.
- `src/plugins-sdk/sdk.ts`, `src/plugins-sdk/internal/factory.ts` (new member, recorded on the plugin load result), the canonical fake SDKs.
- `src/index.ts`, `src/lifecycle.ts`, `src/configWatcher.ts` (run the coverage check), `src/i18n/strings/en.ts` and `fr.ts` (notice strings).
- Reads `getConnectionMcpServers()` from `src/mcp.ts`. Does not touch `src/connections/` or `src/tools/pluginConnectionGate.ts`.
- Docs: `CLAUDE.md`, `docs/plugin-connections.md`, `.claude/skills/create-tool-mapping/SKILL.md`.
- First consumer: an external plugin calls the new member with its existing tool-mapping JSON.
