# Tasks

## 1. Permission registry and types

- [x] 1.1 Add `defaultWhere` (`dm` | `private` | `anywhere`, optional) to `connectionFeatureSpecZod` and `RegisteredFeature` in `src/connections/registry.ts`; verify `registry.test.ts` covers a valid default, an invalid value refused, and omission meaning `anywhere`
- [x] 1.2 Create `src/connections/permissions.ts` with `src/connections/permissions.test.ts`: the type table (D3: value schema, evaluator; widget builders come in group 5), the permission spec zod schema (key, label, features, type, default, options for `select`, `evaluate` required for `boolean` / `select`), `registerConnectionPermission(pluginName, spec)` (refuses unknown feature keys, duplicates, invalid defaults), the built-in `<featureId>/where` permission per registered feature, `permissionsForFeature(featureId)`, `effectiveValue(permission, stored)` (stored value if valid for the type and options, else the default, warning once per id and raw value), and `clearPluginPermissions` called beside `clearPluginConnections` on plugin reload (`src/lifecycle.ts`; it never touches stored values); verify tests cover each refusal (unknown feature, duplicate key, default outside the type, empty feature list, `select` / `boolean` without an evaluator), a permission over two features, built-in Where ids, clearing only the reloading plugin's permissions, and `effectiveValue` with an invalid stored `select` value
- [x] 1.3 In the same module, add `evaluateFeature(featureId, facts, storedValues)` returning allowed, or denied with permission id and reason: core evaluators for `conversation` (`none` denied, even for `anywhere`), `role`, `channels` (DM and group DM allowed), and plugin evaluators in try/catch (throw or malformed return denies and logs); verify the tests from the spec's core-type and plugin-type scenarios pass

## 2. Persisted values

- [x] 2.1 Create `src/connections/permissionStore.ts` with its unit test: `createRecordStore` over `data/state/connection-permissions.json`, permissive entry schema `{ value: unknown, toolOverrides?: record, setBy, setAt }`, `loadPermissionValues()` and `savePermissionChanges(changes, setBy)` (set and remove in one write, keeping `toolOverrides`); verify tests cover a corrupt file (no values, file untouched), removal back to default, and overrides kept across a save

## 3. Gate enforcement

- [x] 3.1 Add `not_permitted` to `ConnectionStatus` (`src/connections/gate.ts`) and to the status words used by stubs and records; verify `gate.test.ts` and the type-check pass
- [x] 3.2 In `resolveTurnConnections` (`src/tools/pluginConnectionGate.ts`), evaluate every required feature's permissions against the turn's facts (requester, role, conversation, channel, addressed) through an injected dep: a denied feature leaves `usableFeatures`, takes status `not_permitted` with `deniedBy` and reason, and its shared resources are dropped; verify `pluginConnectionGate.test.ts` covers a granted user denied by Where in a channel, an ungranted user denied (status `not_permitted`, not `not_connected`), a shared Doc no longer in shared mode (for an ungranted user and for a granted user's own read), and an allowed turn unchanged
- [x] 3.3 Give `connectionToolVerdict` the `not_permitted` stub message (D7, English, no connect advice) and add `deniedBy` to `TurnConnectionRecord`; verify tests assert the Where wording for `dm` and `private`, a plugin reason passed through, and the record entry
- [x] 3.4 Add a test in `src/claude/connectionServerTurn.test.ts` and `src/tools/query/attachIntegration.test.ts` that a connection-bound server whose feature is denied is neither re-attached nor attachable (driven by `usableFeatures` from the gate, mocked); verify both pass

## 4. SDK surface

- [x] 4.1 Add `registerConnectionPermission`, `ConnectionPermissionSpec`, `PermissionFacts` and `PermissionVerdict` to `src/plugins-sdk/sdk.ts`, wire it in `src/plugins-sdk/internal/factory.ts` (bound to the plugin name, returns `RegistrationResult`), and add `defaultWhere` to `ConnectionFeatureSpec`; verify the factory test registers and refuses through the SDK, `sdkHelpers.guard.test.ts` passes, and `npm run typecheck:external-plugin` passes
- [x] 4.2 Document permissions in `docs/plugin-connections.md` (types table, defaults, evaluator rules, ids, phase 2 note) and the connections section of `CLAUDE.md`; verify the documented example compiles in `fixtures/external-plugin/`

## 5. Admin Home Tab modal

- [x] 5.1 Create `src/slack/connectionPermissionsModal.ts` with its unit test: the modal builder and submission parser per type (static select with a "use default" first option for `conversation`, `role`, `select` and `boolean` (on / off), and `multi_conversations_select` excluding DMs plus a "use the default channels" checkbox for `channels`); verify unit tests round-trip each type through build and parse
- [x] 5.2 Create `src/slack/handlers/connectionPermissions.ts` with its unit test: Manage permissions button action (opens the modal for the provider's features, admin re-checked), view submission (re-checks admin or owner, validates every value, writes through `savePermissionChanges`, refreshes the Home Tab; a non-admin, or any value that fails its type such as a removed `select` option, gets a modal error and nothing from the submission is stored); register it in `src/slack/app.ts`; verify tests use `createSlackClientMock` / `createBlockActionArgs` and assert `views.open`, the stored changes and the refusal
- [x] 5.3 Add the Manage permissions button to provider rows in `buildConnectedAccountsSection` (`src/slack/homeTab.ts`) for admin and owner viewers only; verify `homeTab.test.ts` covers member, dev, admin and a provider without features
- [x] 5.4 Add the modal chrome, core type option labels and the button to `src/i18n/strings/en.ts` and `fr.ts`; verify the i18n parity test passes

## 6. Google plugin defaults

- [x] 6.1 Declare `defaultWhere: "dm"` on every Google feature (`docs`, `calendar`, `calendar-edit`, `gmail`) in `src/plugins/google/provider.ts` and document it in `docs/google-plugin.md`; verify `provider.test.ts` asserts the four defaults

## 7. Integration checks

- [x] 7.1 Add `src/connections/permissions.integration.test.ts`: register a feature with a plugin permission, store an admin value, resolve a turn through the real gate, registry and store over a temp state dir, and assert the feature's tools are stubbed with the right message in a channel and registered in a DM, and that a connection-bound server bound to that feature is dropped from the turn's catalog registry (`registryForTurn`) in the channel; verify it passes
- [x] 7.2 Run `npm run check`; verify every gate passes
- [x] 7.3 Run `openspec validate connection-feature-permissions --strict`; verify it passes

## Workflow follow-up

- Live test on the running bot through the coordinator: Calendar edit in a channel thread (stub) vs a DM (works), then widen it from the modal and retry in the channel.
- Archive the change with the implementation commit.
