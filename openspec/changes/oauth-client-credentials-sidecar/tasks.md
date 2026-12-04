## 1. Schema

- [x] 1.1 Add `oauthClientCredentials` to `sidecarEntryZod` (`port`, `upstream`, `allow`, `credential`, https `tokenUrl`, `scope`, `authHeader`)
- [x] 1.2 Schema tests: valid entry, non-https `tokenUrl` refused, empty `scope` refused

## 2. Proxy

- [x] 2.1 Token client (`src/sidecarProxy/oauthTokens.ts`): client-credentials request with HTTP Basic auth, single in-flight request, renewal skew, `invalidate()`
- [x] 2.2 Make the credential header asynchronous in `credential.ts` and `handler.ts`; call the kind's rejection hook on an upstream 401
- [x] 2.3 Wire the kind in `server.ts` (credential file parsed with zod)
- [x] 2.4 Unit tests for the token client, credential header and handler; an integration case in `handler.integration.test.ts`

## 3. Docs

- [x] 3.1 `docs/sidecars.md`: the new kind
- [x] 3.2 `docs/linear-integration.md`: the OAuth app through the sidecar

## 4. Verify

- [x] 4.1 `openspec validate oauth-client-credentials-sidecar --strict`
- [ ] 4.2 `npm run check` passes in CI
