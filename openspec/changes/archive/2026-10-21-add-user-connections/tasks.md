## 1. Store and crypto

- [x] 1.1 Create `src/connections/crypto.ts` (AES-256-GCM with AAD); tests for round-trip, wrong key, and swapped AAD
- [x] 1.2 Create `src/connections/store.ts` on `createRecordStore` (`src/state/resilientStore.ts`), keyed `${userId}|${provider}`, at `<secure>/secrets/connections.json`, with `deps` writing `FILE_MODE` (`0600`) and creating `DIR_MODE` (`0700`) from `src/secureDir.ts`, `contexts` enum `["dm"]`, get/upsert/delete/markExpired; tests with mocked fs, including that an entry never holds an access token
- [x] 1.3 Add the `CLACK_SECRETS_KEY` readiness check (inert + one owner DM per boot via `queueOwnerNotice`); tests

## 2. Providers, features and the OAuth engine

- [x] 2.1 Create `src/connections/registry.ts`: provider registration with zod (https endpoints, client key names, base scopes, authorize params, account checks, non-empty `apiHosts`, unique key, owner plugin) and feature registration (provider registered by the same plugin), replace on reload; tests for each refusal
- [x] 2.2 Create `src/connections/oauth.ts`: authorize URL (PKCE S256, state, loopback redirect, scopes, params), pending-state map (10 minutes, single use, user-bound), redirect parsing (a paste without `code`/`state` doesn't consume the state), code exchange with the declaring plugin's client credentials (`readPluginSecret`), id-token claim checks, granted-feature derivation (union with an existing grant's features), revoke; tests for each refusal path and a failed exchange
- [x] 2.3 Create `src/connections/tokens.ts`: access-token cache, single-flight refresh, `invalid_grant` → expired, redaction registration; tests with fake timers and a mocked fetch

## 3. Gate, context and fetch

- [x] 3.1 Add `isGroupDm` (from `is_mpim`) to `ChannelInfo` in `src/slack/channelCache.ts` and export a `conversationKind` (`dm`/`group`/`channel`) derived from `getChannelInfo`; tests
- [x] 3.2 Create `src/connections/gate.ts` (`isConnectionUsable`: active, feature listed, context allowed, scopes present); tests
- [x] 3.3 Create `src/connections/callContext.ts` (issue a random `callId`, track live calls, look a context up); in `src/tools/server.ts`'s plugin tool wrapper, pass the `TurnContext` as the handler's second argument for the duration of the call (`none` for cron, investigation, worker and plugin turns); tests for live, finished and `none` contexts
- [x] 3.4 In the plugin tool loop of `src/tools/server.ts`, register connection-gated tools only when usable; register per-feature stubs in DMs; add the where-to-use prompt line elsewhere; tests per spec scenario
- [x] 3.5 Create `src/connections/fetch.ts` (`connections.fetch`: live call id, registered provider, usable grant, https and `apiHosts`, `authorization` header refusal, token attach, response header stripping, reconnect error on an expired grant); tests
- [x] 3.6 Default `redact.result: true` on connection-gated plugin tools, merged into the definition's own `redact` unless it sets `result: false`, and collect plugin tools' `redact` into the `toolRedactions` map in `src/tools/server.ts`; tests for the default and the opt-out

## 4. SDK surface

- [x] 4.1 Add `registerConnectionProvider`, `registerConnectionFeature`, `connections.fetch`, `registerRefKind`, the `TurnContext` type and `registerTool`'s optional `{ requires }` argument to `src/plugins-sdk/sdk.ts` and `src/plugins-sdk/internal/factory.ts`; extend the canonical fake SDK in the plugin test helpers
- [x] 4.2 Add plugin reference kinds to `src/slack/slackRefs.ts` (`plugin` parsed-ref variant, `SlackPluginRef`, patterns run over non-Slack URLs, registration checks) and `src/tools/resolveRefForReader.ts`; tests for matching, `<url|label>` markup, the skip-when-no-reader rule, the must-open prompt line, the redirect to the kind's reader, and each registration refusal

## 5. Home Tab

- [x] 5.1 Add the Connected accounts section to `src/slack/homeTab.ts` (Connect, Add features, Disconnect, Reconnect per state); tests
- [x] 5.2 Create `src/slack/handlers/connections.ts` (Connect/Reconnect/Add features modal with granted features pre-checked, paste submit, Disconnect), keyed on `body.user.id`; tests with `createSlackAppMock` / `createBlockActionArgs`, including one user's action leaving another's connection untouched
- [x] 5.3 Add EN and FR strings; the parity test passes

## 6. Purge

- [x] 6.1 In `src/slack/rosterSync.ts`, collect the ids of `users.list` members with `deleted: true` and pass them to a connections purge that revokes and deletes their connections; tests

## 7. Docs and verification

- [x] 7.1 Document the mechanism in CLAUDE.md (declaration, gate, turn context, fetch, DM-only contexts, residual risk) and add a plugin-author guide section
- [x] 7.2 Run `npm run check`
