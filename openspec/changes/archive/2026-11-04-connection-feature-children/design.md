# Design

## Context

See proposal.md for motivation. Relevant current state:

- Features are registered statically at plugin load (`src/connections/registry.ts`); the permission catalog is a fixed Where + Minimum role pair per feature (`src/connections/permissions.ts`), stored by permission id `<featureId>/where` and `<featureId>/minRole` (`src/connections/permissionStore.ts`).
- `resolveTurnConnections` (`src/tools/pluginConnectionGate.ts`) computes the turn's `usableFeatures` and `deniedFeatures` from `PermissionFacts` once per turn.
- A connection-bound server's config is built by `connectionServerConfig` (`src/connections/mcpServers.ts`), called from the turn-start re-attach (`src/claude/connectionServerTurn.ts`), `attach_integration` (`src/tools/query/attachIntegration.ts`) and the in-turn token refresh. Its URL is the `data/mcp.json` URL, unchanged.
- Core already uses `@modelcontextprotocol/sdk`'s `Client` for stdio `listTools` (`src/mcpStdioTools.ts`).
- The children list is only reachable with a user's access token, so it cannot be known at plugin load.

## Goals / Non-Goals

**Goals:**
- Generic in core: nothing names a specific server, parameter or group.
- Zero behavior change for features without `children`, and for a feature with `children` before its first discovery.
- Reuse the existing permission types, store, evaluation and modal machinery for children.

**Non-Goals:**
- Per-user choice of children at Connect (the grant covers every child).
- Refreshing children outside Connect (no periodic or on-attach discovery).
- Filtering tools client-side by name (`disallowedTools`); the server's query parameter does the selection.
- Children of children.

## Decisions

### Child ids and permission ids
A child's id is `<featureId>#<childKey>` (for example `acme-plugin:workspace#users`), and its permissions are `<childId>/where` and `<childId>/minRole` in the existing permission store. `#` cannot appear in a feature key (`^[a-z0-9-]+$`), so no child id collides with a feature id or a permission suffix. Alternative: a separate store for child values. Rejected: the existing store already has the permissive reader, audit fields and save path.

### Inheritance is "override", not "intersect"
A child without a stored value takes the feature's effective value; a stored child value replaces it. Alternative: the feature's gate always applies on top (intersection). Rejected: it makes "this group in scheduled jobs" impossible without widening the whole feature, which is the case admins asked for. The feature's own values become the default for its children (and the whole gate before discovery).

`permissionsForFeature` gains a child variant whose `defaultValue` is the parent's effective value at evaluation time, so `effectiveValue` and `evaluatePermission` are reused unchanged.

### Turn evaluation
`resolveTurnConnections` computes, for each feature with stored children, the set of usable children (grant usable for the feature, then each child's permissions). It exposes `usableChildren: Map<featureId, ReadonlySet<childKey> | "all">`. A feature with children but no usable child goes to `deniedFeatures` with a child-specific reason, so stubs, prompt notes and the decision log work as today. A feature with no stored children is evaluated on its own permissions only (today's path).

### URL selection
`connectionServerConfig(server, userId, children)` takes the turn's entry for the server's feature and, unless it is `"all"` or absent, sets the declared query parameter on a parsed `URL` (merging with any existing query). Callers pass the turn's entry; the in-turn refresh closure captures it, so a refresh never changes the selection mid-turn. `isUsable` for the refresh stays the feature-level check.

### Discovery on Connect
Both success paths, `completeConnect` (pasted redirect) and `completeClaimed` (OAuth relay), go through `exchangeAndStore` (`src/connections/oauth.ts`), which ends with the new grant stored. Right after the store, it fires `discoverFeatureChildren(provider, grant, accessToken)` without awaiting it, so the Slack response path is never delayed; the access token is the one the code exchange just returned. For each feature of the provider with `children`, listed in the new grant's features, and bound to a connection-bound server in `mcp.json`, it opens a `Client` over `StreamableHTTPClientTransport` at the server's declared URL with the server's headers (token substituted), calls `listTools` with a timeout, dedupes on `_meta[key]`, and writes the result. Errors are logged through `scrub`. Alternative: discover when an admin opens Manage permissions. Rejected: the admin may not have a grant for the provider.

### Persistence
`data/state/connection-feature-children.json`: `{ [featureId]: { children: [{ key, label, description }], discoveredAt } }`, read through the resilient store helpers with a permissive zod schema (entries that fail parse are dropped from the in-memory view with a warning, the file is never rewritten by the reader). An in-memory cache is updated on write so the next turn sees it without a restart.

### Modal
The handler's `buildSections` (`src/slack/handlers/connectionPermissions.ts`) adds one section per stored child after its feature's section, and `buildPermissionsModal` renders each child as a nested section after its feature, using the same Show/Hide, summary and customized marker. The "use default" option is labeled "Same as <feature>" for child rows, and the summary shows the inherited value (for example "Where: DMs, Channels (same as Workspace)"). Child rows reuse the metadata and submission paths since they are ordinary permission ids. Slack's 100-block modal limit bounds the number of children rendered; children past the limit are summarized in one context line.

## Risks / Trade-offs

- [New group upstream appears only after someone connects again] → Documented; an admin can disconnect and reconnect to refresh. Logins last at most the provider's refresh-token lifetime.
- [Discovery uses one user's token; another user might see a different tool list] → Children describe the server's groups, which are global for the servers this targets; permissions still gate per turn, and the server still enforces its own authorization.
- [Many children push the modal past 100 blocks] → Summarize overflow children in a context line; only the shown section renders inputs.
- [Stored values of removed children accumulate] → Kept on purpose (permissive state); they apply again if the child returns.
- [Child removed upstream between Connects] → A turn may still request it and the server refuses the attach (an unknown group is an error response). The attach fails like any failed attach until the next Connect's discovery drops the child.
- [Shared checkout] → The Clack checkout carries other sessions' uncommitted work (`src/i18n/strings/*.ts` often among it); stage only this change's hunks.

## Migration Plan

No migration: no stored data changes shape. Deploy core first, then a plugin that declares `children`. Rollback: a plugin without `children` returns the feature to its single-gate behavior; the children state file is ignored.
