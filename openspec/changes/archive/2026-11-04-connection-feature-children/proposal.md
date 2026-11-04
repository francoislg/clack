## Why

One connection-bound MCP server can carry several tool groups behind a single OAuth scope, selected by a URL parameter (for example `?tools=accounts,users`). Admins need to gate those groups separately, with the same Where and Minimum role controls a feature has: "accounts in scheduled jobs, users in DMs only". Today a feature is all-or-nothing, and its permissions are a fixed pair per feature.

## What Changes

- A plugin MAY declare that a connection feature has **children** discovered from its bound MCP server: the `tools/list` `_meta` keys that name a tool's group, label and description, and the URL query parameter that selects groups.
- On every successful Connect for the feature's provider, core lists the bound server's tools with the new access token and stores the feature's children (key, label, description), replacing the earlier list. A failed discovery keeps the earlier list and never fails the Connect.
- Each child has its own Where and Minimum role permissions. A child with no stored value uses its parent feature's effective value ("Same as parent"); a stored child value overrides the parent's.
- Per turn, core evaluates every child. The connection-bound server is attachable only when at least one child is usable, and its URL carries the query parameter listing the usable children; when every child is usable, the parameter is omitted. Before any discovery, the feature behaves as today.
- The Manage permissions modal shows each child as a sub-section under its feature, with "Same as <feature>" or custom Where and Minimum role, and a one-line summary when hidden.
- Children have no scopes of their own and never appear in the Connect/Edit feature checkboxes.

## Capabilities

### New Capabilities
- `connection-feature-children`: declaring discovered children on a feature, discovering and storing them on Connect, and per-turn child evaluation that selects the server's tool groups.

### Modified Capabilities
- `connection-permissions`: children get the Where and Minimum role permissions, inheriting the parent's values by default; the Manage permissions modal shows them as sub-sections.
- `connection-mcp-servers`: availability requires a usable child when the feature has children, and the attach URL carries the usable children's query parameter.
- `plugin-connections`: children have no scopes and are never Connect/Edit choices; the feature's grant covers them.

## Impact

- `src/connections/registry.ts` (feature spec schema), `src/plugins-sdk/` (public type), `src/connections/permissions.ts` (child permissions, inheritance), a new `src/connections/featureChildren.ts` (discovery and state file under `data/state/`), `src/connections/oauth.ts` (discovery after a successful pasted or relay Connect), `src/tools/pluginConnectionGate.ts` (usable children per turn), `src/connections/mcpServers.ts` and `src/claude/connectionServerTurn.ts` / `src/tools/query/attachIntegration.ts` (URL per turn), `src/slack/connectionPermissionsModal.ts` and `src/slack/handlers/connectionPermissions.ts` (child sub-sections), `src/i18n/strings/en.ts` / `fr.ts`, `docs/plugin-connections.md`.
- Uses the existing `@modelcontextprotocol/sdk` client with its Streamable HTTP transport; no new dependency.
- Existing features and stored permission values are unchanged; a feature without a children declaration behaves exactly as today.
