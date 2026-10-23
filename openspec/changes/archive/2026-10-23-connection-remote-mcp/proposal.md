## Why

Every MCP server Clack attaches acts with Clack's own credentials. A remote MCP server that authorizes each user individually (an OAuth-protected `acme` workspace server) needs the requester's **own** token, and must never be reachable from anyone else's turn. User connections already acquire, store and refresh such tokens; nothing lets an MCP server use them.

## What Changes

- A `data/mcp.json` remote (`http`/`sse`) entry MAY declare `connection: "<plugin>:<feature>"` and reference `${CLACK_CONNECTION_TOKEN}` in its headers. Such a **connection-bound server** holds no credential: core substitutes the requester's fresh access token each time it attaches the server. Its URL must be https with a host in the feature's provider `apiHosts`.
- A connection-bound server is available only in an **addressed** turn whose requester's grant makes the feature usable: only then is it listed in the integrations catalog and attachable through `attach_integration`. Every other turn (other users, unaddressed, scheduled, plugin, investigation, system) never gets it. An addressed turn without a usable grant gets the feature's existing connect stub.
- It is always attached through the SDK's `setMcpServers`, never passed in the session-start server set, so the token never reaches the CLI's command line.
- Attachment is recorded on the requester's private conversation entry, not on the session, and re-attached with a fresh token at the start of each of that requester's addressed turns in the thread. The session-wide `attachedIntegrations` never holds it.
- During a turn, core re-attaches the server with a refreshed token before the current one expires.
- Its tools keep their own names (`mcp__<name>__*`), so tool mappings, the catalog and `attach_integration` work unchanged. Their calls are recorded as connection-gated (`connection: true`, result `[redacted]` unless the entry opts out), and shown only to the requester in transcripts.
- The token is registered for redaction and server status configs are never logged.
- No resource sharing between users in this change.

## Capabilities

### New Capabilities

- `connection-mcp-servers`: MCP servers bound to a user connection — declaration, per-turn availability, token injection and refresh, per-requester attachment, privacy of their calls.

### Modified Capabilities

- `lazy-mcp-loading`: the integrations catalog lists a connection-bound server only for a turn that can attach it; session-wide attachment persistence excludes connection-bound servers.

## Impact

- `src/mcp.ts`: zod-parse remote entries (with the new `connection` field), keep `${CLACK_CONNECTION_TOKEN}` literal through env substitution, keep connection-bound servers out of always-on/pre-attached/session-start loading.
- `src/connections/mcpServers.ts` (new): resolves a connection-bound server's feature and checks its URL against the provider's `apiHosts`.
- `src/tools/pluginConnectionGate.ts`: connection features named by `mcp.json` join the turn's feature set.
- `src/tools/query/attachIntegration.ts`, `src/claude/mcpServerManager.ts`: gate and token substitution on attach; per-turn re-attach and in-turn refresh.
- `src/claude/privateConversations.ts`, `src/sessions.ts`: per-requester attached servers on the private conversation entry.
- `src/claude/index.ts`, `src/claude/messageParser.ts`, `src/claude/promptBuilder.ts`: catalog filtering, connection tagging and redaction by server prefix.
- `src/connections/tokens.ts`: expose the cached token's expiry for in-turn refresh.
- Depends on `connection-provider-options` only for the motivating provider (public client, `resource` token parameter); the mechanism itself works with any registered provider.
- No SDK surface change: plugins declare providers and features as today.
