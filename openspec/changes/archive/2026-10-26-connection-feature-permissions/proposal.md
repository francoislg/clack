## Why

A connected feature works in any conversation its requester addresses Clack from, so a user's Calendar edit or Drive access can run in a busy channel thread as easily as in a DM. Admins have no way to say where, or for whom, a big feature may run, and plugins (Google, a connection-bound remote MCP such as an acme workspace server) have no way to ship a safer default or a rule of their own.

## What Changes

- Every connection feature gets a built-in **Where** permission (`dm`, `private` = DMs and group DMs, `anywhere`). The plugin sets its default on `registerConnectionFeature` (`defaultWhere`, `anywhere` when omitted).
- New `sdk.registerConnectionPermission(spec)`: a plugin declares further permissions with its own key (stored as `<plugin>:<key>`), a label, the features it applies to, a type and a default. Types:
  - core-evaluated: `conversation`, `role` (minimum role), `channels` (channel allowlist);
  - plugin-evaluated: `boolean` and `select` (plugin-defined options), each with a synchronous `evaluate(value, facts)` that sees only the turn's facts (requester id, role, conversation kind, channel id, addressed). A thrown error denies.
- Admins (admin+) set every permission's value from the Home Tab's Connected accounts section (a **Manage permissions** modal per provider), or leave it on the plugin's default. Values persist in `data/state/connection-permissions.json` and take effect on the next turn, with no restart.
- The per-turn connection gate removes a feature from the usable set when any permission applying to it denies the turn. This covers plugin tools and connection-bound remote MCP servers alike (catalog, `attach_integration`, per-turn re-attach), and resources shared in the thread are not re-readable through that feature in a denied turn.
- A denied addressed turn gets the feature's stub with a "not available here" reason instead of connect advice; the turn's connection record lists the feature as `not_permitted` with the denying permission.
- The stored value shape (`{ value, toolOverrides? }`) and the evaluator signature (`evaluate(value, facts, tool?)`) leave room for per-tool permissions, designed but not built here.

## Capabilities

### New Capabilities
- `connection-permissions`: permissions on connection features — built-in Where permission, plugin-declared permissions and their types, defaults, the admin Manage permissions modal, persisted values, and evaluation against a turn's facts.

### Modified Capabilities
- `plugin-connections`: feature registration accepts `defaultWhere`; connection-gated tool availability, the connect stub, shared resource reads and the recorded decisions account for a denying permission.
- `connection-mcp-servers`: a connection-bound server is listed and attachable only when its feature's permissions allow the turn.

## Impact

- `src/connections/`: new `permissions.ts` (registry of permissions, types, evaluation) and `permissionStore.ts` (graceful zod state reader/writer); `registry.ts` (`defaultWhere`); `gate.ts` (`not_permitted` status, Where values).
- `src/lifecycle.ts`: clears a plugin's permissions with its connections on reload.
- `src/slack/connectionPermissionsModal.ts` (new): modal build and submission parsing.
- `src/tools/pluginConnectionGate.ts`: `resolveTurnConnections` applies permissions to `usableFeatures` and shared resources; `connectionToolVerdict` stub message; turn record.
- `src/claude/connectionServerTurn.ts`, `src/tools/query/attachIntegration.ts`: no production change; they follow the filtered `usableFeatures`, covered by new tests.
- `src/plugins-sdk/sdk.ts`, `src/plugins-sdk/internal/factory.ts`: `registerConnectionPermission`, `ConnectionPermissionSpec`, `PermissionFacts`; `fixtures/external-plugin/` type-check.
- `src/slack/homeTab.ts`, `src/slack/handlers/connectionPermissions.ts` (new): admin button and modal.
- `src/plugins/google/`: `defaultWhere: "dm"` on every feature (Docs, Calendar, Calendar edit, Gmail).
- `src/i18n/strings/{en,fr}.ts`, `docs/plugin-connections.md`, `CLAUDE.md`.
- No new Slack scope or event; `channels` uses the modal's conversation picker.
