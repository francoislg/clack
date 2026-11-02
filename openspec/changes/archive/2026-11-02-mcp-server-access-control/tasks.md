# Tasks: MCP Server Minimum Role

## 1. Config field

- [x] 1.1 Add `minRole?: Exclude<UserRole, "system">` to `McpServerRegistryEntry` (`src/config.ts`) and describe it in `src/tools/admin/configSchema.ts`
- [x] 1.2 Parse it in `mcpServersZod` (`src/configSchemas.ts`): keep it on the rebuilt entry; fail on an invalid value, listing the valid ones; fail when the name contains `:` or is the built-in `response-rendering` topic. Tests in the schema's test file: each valid value kept, invalid value, `system`, `clack:admin`, `trivia:play`, `response-rendering`, absent field

## 2. Registry view

- [x] 2.1 Add pure `hiddenMcpServers(registry, role)` to `src/mcp.ts`, using `meetsMinimumRole`, with unit tests: each tier against each `minRole`, `system` passes, entries without the field never hidden, input not mutated
- [x] 2.2 Add `isHidden(name)` and the hidden set to `McpServerManager`; the manager's registry and `knownNames()` exclude them. Unit tests in its test file

## 3. Session assembly

- [x] 3.1 Pass the turn's role into `prepareMcpSession` from `buildQuerySetup`. Use the visible registry for always-on, resume pre-load, pre-attached and the manager; use the full registry for the stale check; return the visible registry and the hidden names. Tests: hidden `alwaysLoad` server not loaded; hidden persisted name kept on the session, not loaded or seeded, and no session update made; removed server still pruned; no-`minRole` config gives the same registry as resolution
- [x] 3.2 In `buildQuerySetup`, remove hidden names from the pre-attached topics given to `toolCtx` and `buildSystemPrompt`, through a small exported function with its own unit tests
- [x] 3.3 In `onQuery`, await `dropServers` for the hidden names on `session.attachedIntegrations` or the private conversation's `attachedServers`, bounded by a timeout; a failed or timed-out drop throws so the input is never released to that process. Treat hidden names as not re-attached in `reattachConnectionServers`. Tests: `setMcpServers` called without the name; the hidden connection-bound server gets no token request; no persisted list changed
- [x] 3.4 Add a `holdInputUntilQueryReady` param to `clackSession` (`src/claude/query.ts`): the cold start pushes no user message until `onQuery` settles. `buildQuerySetup` sets it only when the turn resumes with hidden persisted names. Tests in the query test file: nothing pushed before `onQuery` settles, each message pushed once, the resume fallback replays the input, runs without the param behave as today

## 4. `attach_integration`

- [x] 4.1 Check `manager.isHidden(name)` before every other branch in `src/tools/query/attachIntegration.ts`, returning the unknown-integration result through one function shared with the `knowsServer` branch. Tests: exact same text as a never-configured name, hidden name absent from the list, connection-bound server refused with no attach call, `setMcpServers` not called, nothing recorded on the session or attach history

## 5. Other surfaces

- [x] 5.1 `src/startupBaselineSmoke.ts`: per tier, derive the visible registry and load its always-on servers, passing the per-tier result to the measurement; update its tests with a tier below and a tier at `minRole`
- [x] 5.2 `home_open_mcp` reads the viewer's role and passes it to `buildMcpModalView`, which omits hidden names. Tests in both homeTab test files: member doesn't see an admin server, admin does

## 6. Integration, docs and verification

- [x] 6.1 Add `src/claude/mcpMinRole.integration.test.ts`: same config, member and admin turns through `prepareMcpSession` and the real catalog builder, asserting the catalog and the loaded server set for each, and that the persisted list survives the member's turn
- [x] 6.2 Document `minRole` in `docs/tools.md` (what hiding covers, who is checked, the shared-thread limit, internal names rejected), add one line to `docs/user-connections.md`, and one line to the Internal MCP Tools rules in `CLAUDE.md`
- [x] 6.3 Run `npm run check`
- [x] 6.4 Run `openspec validate mcp-server-access-control --strict`
- [ ] 6.5 Live test with a real CLI: an admin attaches a `minRole: "admin"` server, then a member's turn resumes the session and its first model call has none of that server's tools
