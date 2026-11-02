# MCP Server Minimum Role

## Why

Every MCP server in the registry is offered to anyone who can talk to Clack, so an operator cannot keep a server, such as a production database, to admins. A minimum role per server closes that gap with one config field. Below that role, the server behaves as if it did not exist.

## What Changes

- `config.mcpServers.<name>` gains an optional `minRole` (`member`, `dev`, `admin`, `owner`). An entry without it is available to every role.
- Each turn compares its role with `minRole`. Below it, the server is hidden from that turn:
  - it is not in the integrations catalog;
  - `attach_integration` returns the ordinary "Unknown integration" error, and the available list leaves the name out;
  - its tools do not load, even with `alwaysLoad: true`, as a resumed attachment or as a pre-attached topic;
  - a pre-attached topic with the same name contributes no instructions;
  - the Home tab's MCP modal leaves it out for that viewer.
- Nothing tells the requester that a server is restricted.
- A hidden server stays on `session.attachedIntegrations`, so a later turn at a sufficient role still has it.
- `minRole` on a built-in topic, a core group or a plugin group fails at boot. Those have their own gates.
- This limits who can use a server. It is not a data boundary: earlier output in a shared thread stays visible to later turns, and this change adds no private conversations.

## Capabilities

### New Capabilities

- `mcp-access-control`: the `minRole` field, which role each turn is checked with, what hiding covers, and the limits of the guarantee.

### Modified Capabilities

- `lazy-mcp-loading`: always-on loading, the catalog and resume work from the registry the turn's role can see, and staleness is judged against the full registry.
- `connection-mcp-servers`: a connection-bound server hidden from the turn is not re-attached.

## Impact

- `src/config.ts`, `src/configSchemas.ts` (`mcpServersZod` rebuilds entries field by field), `src/tools/admin/configSchema.ts`.
- `src/mcp.ts`: the per-role registry view.
- `src/claude/mcpServerManager.ts`, `src/claude/index.ts`: role passed to `prepareMcpSession`, hidden names filtered from pre-attached topics, unloaded on resume.
- `src/claude/query.ts`: a resumed run with hidden persisted names holds its input until they are dropped.
- `src/tools/query/attachIntegration.ts`, `src/claude/connectionServerTurn.ts`: hidden names refused before the paths that skip the registry.
- `src/startupBaselineSmoke.ts`: MCP servers loaded per role tier.
- `src/slack/homeTab.ts`, `src/slack/handlers/homeTab.ts`: the modal filters by viewer role.
- `docs/tools.md`, `docs/user-connections.md`, `CLAUDE.md` (one line in the Internal MCP Tools rules).
- No state change, manifest change, migration or new Slack string. An existing config behaves the same.
