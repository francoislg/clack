# Design

## Context

- `src/mcp.ts` reads `data/mcp.json` with a bare `JSON.parse`; remote entries pass through as `{ type, url, headers }` after `${ENV}` substitution, which already leaves `${CLACK_SESSION_DOWNLOADS_DIR}` literal for per-session resolution.
- `prepareMcpSession` + `completeSessionStart` build `options.mcpServers` (always-on, pre-attached, clack/plugin, resumed attachments). That set reaches the CLI as `--mcp-config` on its **command line**. `attach_integration` adds servers mid-turn through `McpServerManager.attach` → `Query.setMcpServers` (control channel), and records them on `session.attachedIntegrations`.
- `resolveTurnConnections` computes `usableFeatures` for addressed turns only, from the features plugin tools declare. A non-empty `usableFeatures` already moves the turn into the requester's private conversation (`selectConversation`).
- `MessageParser` tags calls whose full name is in the turn's `connectionTools` set with `connection: true`; connection tools' results are redacted by default.

### Spike (local, Agent SDK `query` + a fake Streamable HTTP MCP server)

| Check | Result |
|---|---|
| Resume without the server that the history used | Works; tool simply absent |
| Resume with it again, new token | Works, no duplicate-tool error; server sees the new token |
| Fork a conversation into one with the server | Works |
| Attach mid-turn via `setMcpServers` | Works; tool found through ToolSearch, header sent |
| 401 mid-turn | Plain tool error; **no OAuth discovery**, even with a `WWW-Authenticate` resource-metadata hint |
| Token in CLI debug log, stderr, session JSONL | Absent (except where the tool echoes it) |
| `setMcpServers` again with a new header mid-turn | Reconnects; next call uses the new token |

## Goals / Non-Goals

**Goals:** a credential-free `mcp.json` entry that acts with the requester's token; tools under their normal names; no exposure outside the requester's addressed turns.

**Non-Goals:** sharing a connection-bound server's resources with other users; a Clack-side MCP proxy; connection-bound stdio servers; plugin-declared remote servers (the server lives in operator config).

## Decisions

### Direct remote server, not a proxy
The CLI talks to the remote server directly with a substituted `Authorization` header. The spike shows per-attach tokens, mid-turn token swaps and clean 401s all work, so a proxy (relaying raw JSON-schema tools through the bundled SDK server, per-call routing) buys nothing v1 needs. It stays the path if resource sharing is ever wanted, since sharing needs per-call grantor routing.

### Declared in `mcp.json`, bound by feature id
`connection: "<plugin>:<feature>"` names a registered feature; its provider gives `apiHosts`. The plugin keeps declaring only the provider and feature; the operator places the server next to every other MCP server, with its registry entry (`alwaysLoad`, `description`) in `config.json`. Remote entries get a zod schema (fail-fast, like the rest of `mcp.json` validation); target checks needing the plugin registry (feature registered, host allowed) run when servers are resolved for a turn, since plugins load after `mcp.json`.

### Attach only through `setMcpServers`
Connection-bound servers are filtered out of always-on, pre-attached and resumed-attachment loading, so the token never lands in `--mcp-config`. An `alwaysLoad: true` registry entry on one is ignored with a warning. Re-attach for a requester's later turn runs right after the manager is bound to the query, through the same `attach` path.

The manager's invariant (every `setMcpServers` carries `sessionStart ∪ attached`) means it stores the **resolved** config (with the token). A token refresh replaces that config and re-sends the full set.

### Per-requester attachment on the private conversation entry
`PrivateConversation` gains `attachedServers?: string[]` (permissive zod). `attach_integration` on a connection-bound name writes there and skips `session.attachedIntegrations`. A turn re-attaches the entry's servers only when it runs in that requester's private conversation **and** the feature is usable this turn. A connection-bound server can only be attached when its feature is usable, which already forces the private conversation, so the shared conversation never sees one.
*Alternative*: re-attach on demand every turn (Claude calls `attach_integration` again). Rejected by the user — re-attach is cheap and keeps the conversation's tools stable.

### Gate: `mcp.json` features join the turn's feature set
`requiredFeatureIds` adds every feature named by a connection-bound `mcp.json` entry. That gives these servers the connect stub, the unaddressed-turn prompt note, the private conversation and the turn's connection record with no new gate logic.

### Proactive in-turn refresh
`getAccessToken` exposes the cached token's `expiresAt`. On attach, core schedules a re-attach one minute before it, the margin at which the token cache stops reusing a token, so the refresh always gets a new one; a re-attach is never scheduled sooner than 30 seconds after the previous one; the timer is cleared on turn end and re-armed after each refresh. A refresh failure logs and leaves the current token.
*Alternative*: react to the CLI's 401 tool error. Rejected — it would parse CLI-authored message text, and the failing call is already lost by then.

### Tagging by server prefix
The turn's connection-tool set gains prefixes: any tool named `mcp__<server>__*` for an attached connection-bound server is tagged `connection: true` and redacted unless the entry declares `redactResults: false`. `find_session_transcript` already limits connection-gated calls to their requester.

### Placeholder handling
`${CLACK_CONNECTION_TOKEN}` stays literal through env substitution (alongside the downloads placeholder) and is substituted only by the attach step. The token goes through `registerSecret` (already done by the token engine), and the manager never logs `mcpServerStatus()` configs, which carry headers.

## Risks / Trade-offs

- [The CLI's 401 message tells Claude to "run /mcp to reconnect"] → The connect stub and the prompt explain the real action; the refresh timer makes a mid-turn 401 rare (provider-side revocation only).
- [A re-attach issued right after bind races the first model request, so the tools may not be in the first request] → MCP tools are deferred behind ToolSearch anyway; Claude finds them on search.
- [Token visible to the CLI process] → Same trust boundary as GitHub's minted token today; the credential guard denies `/proc` reads to the agent.
- [Operator mis-declares `connection` on a server that ignores the token] → Harmless: the server just doesn't authenticate the user.
