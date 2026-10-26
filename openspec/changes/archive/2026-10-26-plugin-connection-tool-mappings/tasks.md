# Tasks

## 1. Tool-mapping schema

- [x] 1.1 Create `src/streaming/toolMappingSchema.ts` with `toolMappingConfigZod` (permissive, unknown keys ignored) and a strict registration variant requiring a non-empty `default`; derive `ToolMappingConfig`, `ToolEntryObject`, `ArgConfig`, `ConditionalHiddenRule`, `GroupEntryObject` and `LocalizedString` from it and update every import site (no re-exports). Add `toolMappingSchema.test.ts` covering both variants (unknown key, missing `default`, localized maps, bad `maxDetails` type); verify with `npm run test:related -- src/streaming/toolMappingSchema.ts`.
- [x] 1.2 Parse each tool-mapping file in `loadToolMappings` through the permissive schema, warning and skipping a mismatch. Move the real-filesystem blocks of `toolMappingLoader.test.ts` (shipped configs, `loadToolMappings` error handling, plugin integration) into `toolMappingLoader.integration.test.ts`, replacing the hand-rolled shipped-file structure checks with a schema parse; add mocked-fs `loadToolMappings` unit tests to `toolMappingLoader.test.ts`, including a schema-mismatch file. Verify both pass.

## 2. SDK member

- [x] 2.1 Add `registerConnectionToolMappings(featureKey, mapping): RegistrationResult` to `ClackSdk` in `src/plugins-sdk/sdk.ts` (parameter type as an alias of the schema's input type) and `connectionToolMappings: Map<string, ToolMappingConfig>` to `PluginLoadResult`; implement it in `src/plugins-sdk/internal/factory.ts` (strict parse via `zodErrorToResult`, error naming the feature, refuse a duplicate key). Add factory unit tests for ok, invalid, duplicate and reload-clears; verify with `npm run test:related -- src/plugins-sdk/internal/factory.ts`.
- [x] 2.2 Add the member to the canonical fake SDK (`src/plugins/trivia/testHelpers.fakeSdk.ts`) and any other `ClackSdk` implementer the type-check flags, and add `connectionToolMappings: new Map()` to every other `PluginLoadResult` literal (`synthesizeErrorResult` in `src/plugins-core/registry.ts`, `stubPlugin` in `src/tools/server.test.ts`, `src/tools/toolNameValidator.test.ts`, `stubPluginLoadResult` in `src/streaming/toolMappingLoader.test.ts`); verify `npm run typecheck` and `npm run typecheck:external-plugin` pass and `src/plugins-sdk/sdkHelpers.guard.test.ts` stays green.

## 3. Loader: connection-bound servers

- [x] 3.1 In `loadToolMappings`, after files and SDK-tool mappings, walk `getConnectionMcpServers()` and resolve each bound server's mapping from the plugin named in its binding, keyed under the server name; skip when a file holds that key; keep an existing SDK-tool mapping and log a warning on collision. Extend `toolMappingLoader.test.ts` (mock `src/mcp.ts` and `plugins-core/state.ts`) for each spec scenario: bound server labelled, default fallback, two servers sharing a feature, another plugin's feature ignored, feature with no bound server adds no key, file replaces whole, collision warning, reload clears.
- [x] 3.2 Confirm the server-name override scenario needs no `toolLabels.ts` change: the 3.1 loader tests show a connection mapping is keyed under the bound server's name, and the existing `toolLabels.test.ts` "server tool-mapping overrides" tests show an override resolves through any mapping key with the label suffix on the default; verify with `npm run test:related -- src/streaming/toolLabels.ts`.

## 4. Missing-mapping owner notice

- [x] 4.1 Add `en`/`fr` strings for the notice title and line (server + connection) in `src/i18n/strings/en.ts` and `fr.ts`; verify the i18n parity test passes.
- [x] 4.2 Create `src/streaming/toolMappingCoverage.ts` (`checkConnectionToolMappings(deps = defaultOwnerNoticeDeps)`: unmapped servers queued with `queueOwnerNotice`, then `flushOwnerNotices()` called, once per process, re-reported after a regression) with `toolMappingCoverage.test.ts` mocking `src/mcp.ts` and the loader, and injecting `OwnerNoticeDeps` mocks; assert both the queued item and the flush call; verify each spec scenario passes.
- [x] 4.3 Call it at boot after plugins load (`src/index.ts`, beside `checkServedToolServers`), at soft restart (`src/lifecycle.ts`, injected dep) and on `mcp.json` reload (`src/configWatcher.ts`, after `resetToolMappingCache`); extend `lifecycle.test.ts` and `configWatcher.test.ts` to assert the call; verify with `npm run test:related` on those files.

## 5. Docs

- [x] 5.1 Document the member, binding rule, precedence and notice in `docs/plugin-connections.md`, the "User connections" and plugin-tool bullets of `CLAUDE.md`, and `.claude/skills/create-tool-mapping/SKILL.md` (where mappings can live); verify each names `registerConnectionToolMappings` and uses only acme examples.

## 6. Integration check

- [x] 6.1 Run `npm run check` and `openspec validate plugin-connection-tool-mappings --strict`; both pass.

## Workflow follow-up

- First consumer (out of this repository, with the user's go-ahead): the external plugin calls `sdk.registerConnectionToolMappings("<feature>", mapping)` with its `tool-mapping/*.json`, guarded by `typeof … === "function"`, and its README drops the `config.json` inline wording. Deploy Clack, then the plugin, through the coordinator.
- Archive the change with its implementation commit.
