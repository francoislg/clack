# Tasks

## 1. Declaration

- [x] 1.1 `src/mcp.ts`: parse remote entries through a zod schema (`type`, `url`, `headers?`, `connection?` matching `<plugin>:<feature>`, `redactResults?`); refuse `connection` on stdio entries and `${CLACK_CONNECTION_TOKEN}` in an entry without `connection`; keep the placeholder literal in `substituteEnvVars`. Expose which loaded servers are connection-bound and their feature. Tests in `src/mcp.test.ts` for each refusal, the literal placeholder, and an unchanged plain remote entry.
- [x] 1.2 Add a resolver (new `src/connections/mcpServers.ts` + unit test) that, given a server name, returns its feature and checks the target: feature registered, URL https with host in the provider's `apiHosts`; logs each refusal once per load. Tests mock the registry.

## 2. Gate and loading

- [x] 2.1 `src/tools/pluginConnectionGate.ts`: add features of connection-bound `mcp.json` servers to `requiredFeatureIds`. Tests: a feature named only by `mcp.json` gets a connect stub in an addressed ungranted turn and is usable for a granted one.
- [x] 2.2 `src/mcp.ts` / `src/claude/mcpServerManager.ts`: exclude connection-bound servers from always-on, pre-attached and resumed-attachment loading; warn on `alwaysLoad: true`. Tests in `mcpServerManager.test.ts` / `mcp.test.ts`.
- [x] 2.3 Catalog: `src/claude/promptBuilder.ts` (or the registry passed to it) omits a connection-bound server whose feature is not in the turn's `usableFeatures`. Tests for listed (usable) and hidden (unaddressed, other user, expired) turns.

## 3. Attach with the requester's token

- [x] 3.1 `src/connections/tokens.ts`: return `expiresAt` with a successful access token. Test in `tokens.test.ts`.
- [x] 3.2 `src/tools/query/attachIntegration.ts`: for a connection-bound name, refuse unless its feature is usable this turn (error naming why), fetch the requester's token, substitute `${CLACK_CONNECTION_TOKEN}`, attach through the manager, and record the name on the requester's private conversation entry instead of `session.attachedIntegrations`. Tests: refused for unusable/other-user turns, token substituted, session attachments untouched, private entry updated; token-fetch failure returns an error and adds no server.
- [x] 3.3 `src/claude/privateConversations.ts` + `src/sessions.ts`: `attachedServers?: string[]` on `PrivateConversation` (permissive zod) and a helper to add a name. Tests in `privateConversations.test.ts` and the sessions schema test.
- [x] 3.4 `src/claude/index.ts` / `mcpServerManager.ts`: after the manager binds to the query, re-attach the private entry's connection-bound servers whose feature is usable this turn, each with a fresh token. Tests: re-attached in the requester's addressed turn; not attached in an unaddressed turn, another user's turn, or after the grant expired.

## 4. In-turn refresh

- [x] 4.1 `src/claude/mcpServerManager.ts`: after each connection-bound attach, schedule a re-attach one minute before `expiresAt` (the token cache's refresh margin, so the refresh gets a new token; never sooner than 30 s after the previous one) with a fresh token (replacing the stored resolved config, re-sending the full set); clear timers when the run ends; on refresh failure log and keep the current token. Tests with `vi.useFakeTimers()`: re-attach fires before expiry, timer cleared on teardown, failure keeps the old config.
- [x] 4.2 Make sure no manager log line includes a server config or `mcpServerStatus()` config. Test asserting a failed attach's log holds no token.

## 5. Privacy

- [x] 5.1 `src/claude/messageParser.ts`: tag `mcp__<server>__*` calls of attached connection-bound servers with `connection: true` and redact their results unless the entry declares `redactResults: false`. Tests in `messageParser.test.ts`.
- [x] 5.2 Test in `src/tools/query/findSessionTranscript.test.ts` that another user sees only tool name and timestamp for a `mcp__acme__*` call.

## 6. Integration, docs, verification

- [x] 6.1 `src/claude/connectionMcpServers.integration.test.ts`: a granted user's addressed turn attaches `acme` with their token, a second user's turn in the same thread gets nothing, the granted user's next turn re-attaches with a fresh token (SDK `query` mocked at the boundary).
- [x] 6.2 Confirm `checkServedToolServers` and the startup baseline smoke test never list a connection-bound server (no token at boot); add a test where they could.
- [x] 6.3 Docs: `docs/plugin-connections.md` section "Connection-bound MCP servers" with an `acme` `mcp.json` + registry example; CLAUDE.md "User connections" bullet; `data/mcp.json` example if one exists.
- [x] 6.4 `npm run check` passes.
- [x] 6.5 `openspec validate connection-remote-mcp --strict` passes.
