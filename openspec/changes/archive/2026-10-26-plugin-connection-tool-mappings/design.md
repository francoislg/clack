# Design

## Context

- `src/streaming/toolMappingLoader.ts` builds one `ResolvedToolMapping` per key from the shipped and operator `tool_mapping/*.json` files (the operator file replaces the shipped file whole), then adds plugin SDK-tool mappings from `getLoadedPlugins()`, filling only tools a file leaves unlisted. Files are read with `JSON.parse(...) as ToolMappingConfig`, with no schema check.
- `toolLabels.ts` resolves `mcp__<server>__<tool>` through `config.mcpServers[server].toolMapping?.name ?? server`.
- Connection-bound servers are read by `getConnectionMcpServers()` in `src/mcp.ts` (`name → { feature: "<plugin>:<key>", … }`). `src/connections/` (target checks, gate) is being changed by another session and stays untouched here.
- Plugin registrations live on the plugin's `PluginLoadResult`, rebuilt on every plugin reload (`toolMappings` is the precedent).
- Owner notices that can fire before Slack connects use `queueOwnerNotice` (`src/slack/ownerDm.ts`), flushed once Slack is up.

## Goals / Non-Goals

**Goals:**
- A plugin ships labels for the connection-bound servers of its own features; core decides which servers they apply to.
- One zod schema is the source of truth for the mapping format, for files and registrations.
- The owner learns about a connection-bound server with no labels.

**Non-Goals:**
- Labels for plain `mcp.json` servers with no connection (files cover them).
- A `config.json` inline mapping field.
- Changing how connection-bound servers are attached, gated, or validated.

## Decisions

### SDK member separate from the connection registry

`sdk.registerConnectionToolMappings(featureKey, mapping): RegistrationResult` is a new `ClackSdk` member. The factory validates and records it on the plugin load result as `connectionToolMappings: Map<featureKey, ToolMappingConfig>`. It is not a field on `registerConnectionFeature`.

- Labels are a task-card concern, not a connection one, and this keeps `src/connections/registry.ts` untouched.
- It does not require the feature to be registered first: ownership comes from the namespace (`<plugin>:<featureKey>` is built from the calling plugin's name), and a server whose feature isn't registered is unusable anyway.
- Alternative: a `toolMappings` field on the feature spec. Rejected: it would edit the connection registry and couple feature registration to UI labels.

### The mapping applies by binding, not by name

The loader, after files and SDK-tool mappings, walks `getConnectionMcpServers()`. For each server bound to `<plugin>:<key>`, it takes that loaded plugin's mapping for `key` and resolves it under the server's name with `resolveConfig`. Ownership is structural: the loader only ever looks up a plugin's mapping by the plugin named in the server's binding.

- The server keeps any name the operator chooses (the first consumer needs a root-level name to stay within the 64-character tool-name limit), so a `<plugin>_` prefix rule would not work.
- `toolMapping: { name, label }` on another registry entry reuses the mapping with no extra code, because it is keyed under the server name.

### Precedence

1. A file for the server name (operator tier replacing shipped tier, as today) replaces the connection mapping whole. The connection mapping is a full config (`default`, `group`, `argOptions`), so merging tool by tool, as SDK-tool mappings do, would mix two `default`s and two groups.
2. If the key already holds a plugin SDK-tool mapping (the plugin's default server has the same name as the bound server), the SDK mapping stays and a warning is logged. Two MCP servers with one name cannot both be attached, so this is an operator misconfiguration, not a case to merge.

### One schema, two strictness levels

A new `src/streaming/toolMappingSchema.ts` exports `toolMappingConfigZod` (shape of `ToolMappingConfig`, localized strings as `string | Record<string, string>`). `ToolMappingConfig` and its member types are derived from it with `z.infer`, replacing the hand-written interfaces.

- Files (graceful reader): parse permissively, ignoring unknown keys, so an operator file with a stray key keeps loading. A mismatch logs a warning and skips the file, which is what the spec already requires.
- Registration: a strict variant (`.strict()` at each object level) plus a required non-empty `default`. Plugin code is under its author's control, so a typo should fail loudly. Errors are formatted with `zodErrorToResult`.
- The SDK façade declares the parameter type as an alias of the inferred input type, the same way it declares `ToolMapping`. That puts it in `sdk.d.ts` for external plugins, with no re-export.

### Coverage check

A new `src/streaming/toolMappingCoverage.ts` exports `checkConnectionToolMappings()`. For each `getConnectionMcpServers()` entry it asks the loader whether a mapping exists under the server name (from a file or a connection mapping), and queues an owner notice for each unmapped server not yet reported. A module-level set records the reported servers; a server found mapped is removed from it, so a later regression reports again.

- Called at boot after plugins load (beside `checkServedToolServers` in `src/index.ts`), at soft restart (`src/lifecycle.ts`, as an injected dep) and on `mcp.json` reload (`src/configWatcher.ts`, after `resetToolMappingCache`).
- Uses `queueOwnerNotice` with new `en`/`fr` keys, then calls `flushOwnerNotices()` itself (injected `OwnerNoticeDeps`, as `reportRefusedMcpServer` in `src/mcpCredentialCheck.ts` does): boot flushes before this check runs and the `mcp.json` reload path never flushes, so delivery can't rely on a later flush. Before Slack connects the flush is a no-op and the boot flush sends it.
- Alternative: refuse to attach an unmapped server. Rejected: a missing label is cosmetic.

## Risks / Trade-offs

- [The schema rejects a shipped or operator file that loads today] → Permissive parsing for files; a test parses every shipped `data/default_configuration/tool_mapping/*.json` through the schema.
- [Notice noise across reloads] → Once-per-process set per server; reloads repeat nothing.
- [A plugin maps a feature whose server uses a different plugin's name prefix] → Ownership is by binding, never by name, so this cannot cross plugins.

## Migration Plan

No data migration. Deploy Clack; the coordinator then deploys the first consumer plugin, which calls the new member with its existing tool-mapping JSON. Rollback: redeploy the previous image; the plugin's call then fails as an unknown member, so the plugin should guard with `typeof sdk.registerConnectionToolMappings === "function"` until both are deployed.
