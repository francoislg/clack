# Tasks

## 1. Provider spec

- [x] 1.1 `src/connections/registry.ts`: make `clientSecretKey` and `account` optional; add `redirectPath` (string starting with `/`) and `tokenParams` (`[name, value][]`, refusing `grant_type`, `code`, `code_verifier`, `redirect_uri`, `refresh_token`, `client_id`, `client_secret`). Extend `registry.test.ts`: public-client spec accepted, `redirectPath: "callback"` refused, reserved token param refused, Google-shaped spec unchanged. Verify with `npm run test:related -- src/connections/registry.ts`.
- [x] 1.2 Check the provider spec type exposed by `src/plugins-sdk/sdk.ts` follows the widened schema (all additions optional); `npm run typecheck` passes.

## 2. Token endpoint and revoke

- [x] 2.1 `src/connections/tokenEndpoint.ts`: `clientCredentials` returns `{ clientId, clientSecret? }`, requiring the secret only when `clientSecretKey` is declared; `postTokenEndpoint` omits `client_secret` when absent and appends the provider's `tokenParams`. Tests in `tokenEndpoint.test.ts`: public client body has `client_id` and no `client_secret`; missing client id names the key; token params present on both grant types; confidential provider body unchanged.
- [x] 2.2 `src/connections/oauth.ts`: `postRevoke` sends the client credentials (`client_id`, `client_secret` when declared) with the token. Tests in `oauth.test.ts` for both a public and a confidential provider.

## 3. Connect flow

- [x] 3.1 `src/connections/oauth.ts`: derive the redirect URI from the spec (`http://127.0.0.1` + `redirectPath`) for both the consent link and the code exchange. Tests: consent link and exchange carry `http://127.0.0.1/callback`; `parseRedirect` reads a pasted `http://127.0.0.1/callback?code=…&state=…`; a provider without `redirectPath` still uses `http://127.0.0.1`.
- [x] 3.2 `src/connections/oauth.ts` + `store.ts`: skip the account check when the provider declares no `account` and store the grant without `account` (grant schema field optional, permissive). Tests: connect without id_token succeeds for an account-less provider; a provider declaring `account` with no id_token still fails and revokes; a stored grant without `account` reads back.
- [x] 3.3 `src/slack/homeTab.ts` and `src/slack/handlers/connections.ts`: when a grant has no `account`, use new `connections.home.active_no_account`, `connections.home.expired_no_account` and `connections.modal.connected_no_account` strings (EN + FR in `src/i18n/strings/`). Tests in the existing homeTab / connections handler test files; the i18n parity test passes.

## 4. Refresh safety

- [x] 4.1 `src/connections/tokens.ts`: keep the latest rotated refresh token in memory and prefer it over the stored secret; log a failed persist at error level; drop it in `forgetConnectionTokens` (reconnect, disconnect; a feature edit's `forgetAccessToken` keeps it), on `invalid_grant`, and in `resetTokenCacheForTesting`. Tests in `tokens.test.ts`: persist fails → next refresh sends R2; persist succeeds → next refresh sends R2; reconnect (forget) → next refresh uses the new stored token, not the old rotated one.
- [x] 4.2 Pin expiry rules in `tokens.test.ts` and `fetch.test.ts`: refresh 503, timeout and network failure leave the grant `active` (no `markConnectionExpired` call); a resource-API 401 or 503 through `connections.fetch` leaves it `active`; `invalid_grant` still expires it.

## 5. Docs and verification

- [x] 5.1 `docs/plugin-connections.md`: document `redirectPath`, optional `clientSecretKey` (public clients), `tokenParams`, optional `account`, and client credentials on revoke, with an `acme` public-client example. Update the CLAUDE.md "User connections" bullets for the new provider fields.
- [x] 5.2 `npm run check` passes.
- [x] 5.3 `openspec validate connection-provider-options --strict` passes.

## Workflow follow-up

- The external plugin SDK bundle (`.d.ts` of `src/plugins-sdk/sdk.ts`) needs regenerating after this lands; tell the coordinator.
