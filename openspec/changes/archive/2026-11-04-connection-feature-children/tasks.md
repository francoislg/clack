# Tasks

The Clack checkout carries other sessions' uncommitted work: stage only this change's hunks in every file.

## 1. Children declaration

- [x] 1.1 Add the optional `children: { mcpMeta: { key, label, description }, mcpQueryParam }` to `connectionFeatureSpecZod` in `src/connections/registry.ts` and to the public SDK feature spec type; cover acceptance and refusal (missing `mcpQueryParam`, empty key names) in `src/connections/registry.test.ts` and verify with `npx vitest run src/connections/registry.test.ts`
- [x] 1.2 Document the declaration in `docs/plugin-connections.md` (with an `acme` example)

## 2. Children store and discovery

- [x] 2.1 Create `src/connections/featureChildren.ts`: the permissive zod schema, read/write of `data/state/connection-feature-children.json` through the resilient store helpers, an in-memory cache updated on write, and `getFeatureChildren(featureId)`; unit-test corrupt file, bad entry, round trip and a write seen by the next read without reload in `src/connections/featureChildren.test.ts`
- [x] 2.2 Add `discoverFeatureChildren(provider, grant, accessToken)` in `src/connections/featureChildrenDiscovery.ts`: for each feature of the provider declaring `children`, listed in `grant.features` and bound to a connection-bound server, list tools over Streamable HTTP with the token (no query parameter, with a timeout), dedupe on `_meta[key]` (first tool's label and description), skip and warn on invalid keys, replace the stored list, keep it on failure (network error, error response, no keyed tool), scrub logs; unit-test with the MCP client mocked at its boundary (groups, invalid key, no keyed tool, network error, error response, feature not granted)
- [x] 2.3 Call `discoverFeatureChildren` from `exchangeAndStore` in `src/connections/oauth.ts` right after the grant is stored, without awaiting it, so both `completeConnect` and `completeClaimed` trigger it; assert in `src/connections/oauth.test.ts` that it is called on success (pasted and relay) and not on failure, and that a rejection does not change the Connect result

## 3. Child permissions and turn evaluation

- [x] 3.1 In `src/connections/permissions.ts`, add child ids (`<featureId>#<childKey>`), `permissionsForChild` whose defaults are the parent's effective values, and `evaluateChild`; unit-test Same as parent, override (Scheduled jobs on a child only), parent change propagating, and invalid stored child value in `src/connections/permissions.test.ts`
- [x] 3.2 In `resolveTurnConnections` (`src/tools/pluginConnectionGate.ts`), compute `usableChildren` per feature with stored children, move a feature with no usable child to `deniedFeatures` with a child-specific reason, and leave features without stored children on today's path; unit-test the scheduled-run, no-usable-child, before-discovery and feature-not-in-grant (no child usable) scenarios in `src/tools/pluginConnectionGate.test.ts`

## 4. Attach URL

- [x] 4.1 Make `connectionServerConfig` (`src/connections/mcpServers.ts`) take the turn's children entry and set the declared query parameter on the parsed URL (omitted for all/none-declared, merged with an existing query); unit-test the `connection-mcp-servers` URL scenarios in `src/connections/mcpServers.test.ts`
- [x] 4.2 Pass the turn's entry from `src/claude/connectionServerTurn.ts` and `src/tools/query/attachIntegration.ts` (including the refresh closure); assert in their tests that the re-attach in another place carries the new selection and that an in-turn refresh keeps it
- [x] 4.3 Add a `src/connections/featureChildren.integration.test.ts` that wires a feature with stored children, real permission evaluation and `connectionServerConfig` end to end (no mocks between them), and verify it passes

## 5. Manage permissions modal

- [x] 5.1 Add one section per stored child after its feature in `buildSections` (`src/slack/handlers/connectionPermissions.ts`), and render child sections in `src/slack/connectionPermissionsModal.ts` (Show/Hide, "Same as <feature>" option, inherited summary, customized marker, overflow context line past the block budget), reusing the submission path for child permission ids; unit-test open, Same as parent save, override save, removed child and overflow in `src/slack/connectionPermissionsModal.test.ts` and `src/slack/handlers/connectionPermissions.test.ts`
- [x] 5.2 Add the EN and FR modal strings and verify the i18n parity test passes
- [x] 5.3 Document child permissions and the Connect-time discovery (and that a new group appears after the next Connect) in `docs/plugin-connections.md`
- [x] 5.4 Add a regression test that the Connect/Edit modal of a provider whose feature has stored children offers one checkbox for the feature and none for its children (the existing connections handler test file)

## 6. Verification

- [x] 6.1 Run `npm run check` and verify it passes
- [x] 6.2 Run `openspec validate connection-feature-children --strict` and verify it passes
