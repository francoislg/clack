# Design

## Context

- One function decides what a turn may use: `resolveTurnConnections` (`src/tools/pluginConnectionGate.ts`) computes the turn's conversation kind, each feature's `ConnectionStatus`, `usableFeatures` and the thread's shared resources. Every consumer reads `usableFeatures`: plugin tool registration (`connectionToolVerdict`), the integrations catalog (`registryForTurn`), `attach_integration`, and the per-turn re-attach of connection-bound servers (`src/claude/connectionServerTurn.ts`). The conversation kind is computed there and not used.
- Features are registered by plugins (`src/connections/registry.ts`) and cleared on plugin reload (`clearPluginConnections`). Connection-bound remote MCP servers are bound to a plugin's feature in `mcp.json`.
- The archived `connections-in-any-conversation` change dropped per-grant `contexts` because a setting each user ticks on their own grant restricts nothing. This change does not bring that back: permissions are admin policy on features, not user settings on grants. `Grants carry no usage contexts` stays as is.
- Precedents: admin-only Home Tab sections whose state lives in `data/state/` (auto-respond rules, the investigations channel); plugin-declared Home Tab fields (`sdk.registerPreferences`); `createRecordStore` (`src/state/resilientStore.ts`) for permissive state files.

## Goals / Non-Goals

**Goals:**
- One enforcement point, so plugin tools, connection-bound MCP servers and shared re-reads cannot disagree.
- An open set of permission keys: a plugin adds its own without core changes.
- Phase 1 storage and evaluator shapes that per-tool permissions extend without migrating data.

**Non-Goals:**
- Per-tool permissions (designed below, not built).
- User-level permissions on their own grants.
- Async evaluators or evaluators that read plugin data at gate time.
- Changing what "addressed" means or which turns get a requester.

## Decisions

### D1. Permissions filter `usableFeatures` inside `resolveTurnConnections`
After `resolveFeatureStatus`, each feature whose status is `usable` is evaluated against every permission applying to it; a denial turns its status into `not_permitted` (new `ConnectionStatus` value) and records the denying permission id and reason on the access object. Shared resources of a denied feature are dropped before `sharedResources` is built, so shared mode is never registered for them. A feature with no grant is still evaluated, so the stub can say "not available here" rather than suggest connecting (connecting wouldn't help).
*Alternative:* check in each consumer (tool assembly, catalog, attach). Rejected: four places to keep in sync, and the remote MCP path was just added to the gate for exactly this reason.

### D2. Built-in Where per feature, plugin permissions on top
Core gives every feature a `conversation` permission with id `<featureId>/where` (e.g. `google:calendar-edit/where`), default from `defaultWhere`. Plugins add more with `sdk.registerConnectionPermission`, ids `<plugin>:<key>`. The `/` cannot appear in a plugin key (`keyZod`), so the two id spaces never collide.
*Alternative:* plugins declare Where themselves. Rejected: a plugin that forgets it leaves admins without the most-asked control, and remote MCP features would need plugin code to get it.

### D3. Typed permissions: schema, evaluator and widget per type
Each type has a zod schema for its value and an evaluator (`permissionValueZod` and `evaluatePermission` in `src/connections/permissions.ts`), and a Block Kit element that edits it (`src/slack/connectionPermissionsModal.ts`, so Slack rendering stays in the Slack layer). Each is an exhaustive `switch` over the closed set of types, so adding a type is a compile error until every site handles it; plugins extend behavior through `boolean` / `select` evaluators, not new types.

| Type | Value | Widget | Evaluator |
|---|---|---|---|
| `conversation` | `"dm" \| "private" \| "anywhere"` | static select | core: compares with the turn's `ConversationKind` (`none` never allowed) |
| `role` | `UserRole` | static select | core: `meetsMinimumRole` |
| `channels` | `string[]` channel ids | `multi_conversations_select` (public and private channels, no DMs) | core: channel turns must be listed; `dm` / `group` allowed |
| `boolean` | `boolean` | static select (on / off) | plugin `evaluate` |
| `select` | one of the plugin's option values | static select | plugin `evaluate` |

The evaluator signature is `(value, facts, tool?) => { allowed: true } | { allowed: false; reason?: string }`, where `facts` is `{ requesterId, role, conversation, channelId, addressed }`. `tool` is always `undefined` in this phase. Plugin evaluators run inside a try/catch; a throw or a malformed return denies and logs.
*Alternative:* plugin evaluators only, core types as helpers. Rejected: the admin UI needs to know the widget, and core types must work for remote MCP features without plugin code.

### D4. Storage: `data/state/connection-permissions.json`
`createRecordStore` keyed by permission id; each entry `{ value: unknown, toolOverrides?: Record<string, unknown>, setBy: string, setAt: string }`. The file schema is permissive (`value: z.unknown()`); the value is validated against the permission's type at read time (D5), so a plugin that is disabled or changes its options never causes state to be wiped. Writes are serialized by the store.
*Alternative:* plugin config files (`data/plugins/<name>/config.json`). Rejected: edited on the VM rather than from Slack, each plugin re-implements parsing, and changes need a soft restart.

### D5. Effective value read per turn
`effectiveValue(permission, stored)` (in `permissions.ts`) = stored value if it parses under the type's schema (for `select`, also one of the declared options), else the default, logging a warning once per (id, raw value). Reads go through the store's in-memory cache, so per-turn evaluation adds no disk I/O.

### D6. Admin modal in its own handler
`src/slack/handlers/connectionPermissions.ts` owns the Manage permissions button action and the view submission; `src/slack/connectionPermissionsModal.ts` builds the modal and parses its state (pure Block Kit, no Slack calls). `buildConnectedAccountsSection` adds the button to a provider row only when the viewer is admin or owner. A permission applying to several features renders once, under the first, with a hint naming all of them. Each select renders with a first option "Use default (<default label>)"; a `channels` permission gets a "use the default channels" checkbox instead. Choosing the default removes the stored entry. A boolean renders as an on / off select, because a checkbox can't express "use default". The submission re-checks the role server-side, validates every value with its type schema, writes the changed entries, and refreshes the submitter's Home Tab. Labels of core types and the modal chrome go through `t()`; permission and option labels are passed already localized by the plugin (as feature labels are today).

### D7. Stub wording and record
`connectionToolVerdict` gives a `not_permitted` feature a stub whose message names the reason: for Where, "<feature> only works in a DM with Clack" / "…in DMs and group DMs"; for others, the evaluator's reason or the permission's label. No connect advice. `TurnConnectionRecord`'s per-feature status gains `not_permitted` plus `deniedBy: <permission id>`. These strings are Claude-facing and stay English.

### D8. Google defaults
Every Google feature (`docs`, `calendar`, `calendar-edit`, `gmail`) declares `defaultWhere: "dm"`: their results are the user's own documents, calendars and mail, and creating, moving or deleting events can email guests, so each works only in a DM until an admin widens it. That changes behavior on deploy: called out in the migration plan.

## Phase 2: per-tool permissions (designed, not built)

- **Shape.** An entry's `toolOverrides` maps a tool name to a value of the same type as the permission; an override can only narrow (the tool is allowed only when both the feature value and the override allow). The evaluator gets the tool name as its third argument.
- **Listing tools.** Plugin tools: from the plugin registry (`requiresConnection` on each tool), no new mechanism. Connection-bound MCP servers: listing needs a user's token, so the modal offers "List tools using my connection" for the admin, and core caches the list in the state file beside the entry.
- **Blocking one tool.** Plugin tools: not registered for the turn (the D1 path, per tool). MCP tools: the server attaches whole, so the tool goes into the query's `disallowedTools` for the turn (query mode does not pass it today), with a `PreToolUse` deny beside the credential guard as a backstop.
- **New remote tools.** A tool not in the cached list follows the feature value; a per-permission "block unreviewed tools" switch can tighten that later.
- Nothing in phase 1 depends on these choices; phase 1 only fixes the entry shape and the evaluator signature.

## Risks / Trade-offs

- [A plugin evaluator is slow or throws on every turn] → synchronous only, called once per feature per turn, wrapped in try/catch that denies; the deny is logged so the owner sees it.
- [Google features stop working in channels and group DMs on deploy] → called out below; an admin widens any of them in one modal save.
- [Admin sets `channels` on a feature used mostly in DMs and expects DMs blocked too] → the type's help text says DMs and group DMs are unaffected; use Where for that.
- [Stale stored value after a plugin changes its options] → default applies with a logged warning; the entry is kept until an admin saves.
- [A `none` conversation (scheduled, system) is never addressed, so Where never matters there] → no change; those turns get no requester tools today.

## Migration Plan

- No data migration: an absent state file means every permission is on its default.
- Deploy note for the owner: every Google feature becomes DM-only by default.
- Rollback: reverting the code ignores the state file; nothing else reads it.
