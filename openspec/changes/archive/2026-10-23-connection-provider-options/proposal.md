## Why

User connections only work today with confidential OpenID providers: the redirect is fixed at `http://127.0.0.1`, a client secret is mandatory, the token endpoint gets no extra parameters, and a connect without an id_token always fails the account check. Many OAuth providers that front an MCP server publish a pre-registered **public** client instead: no secret, a fixed redirect path, an RFC 8707 `resource` parameter on every token request, no `openid` scope, and rotating refresh tokens where replaying an old one revokes the whole grant. Clack cannot connect to them.

## What Changes

- Provider spec gains optional `redirectPath` (e.g. `/callback`): the redirect becomes `http://127.0.0.1<redirectPath>` for both the consent link and the code exchange, and a pasted redirect with that path is accepted.
- `clientSecretKey` becomes optional. Without it the provider is a public client: token and revoke requests carry `client_id` only.
- Provider spec gains optional `tokenParams: [name, value][]`, sent on both the authorization-code exchange and every refresh request (e.g. `resource`).
- `account` becomes optional. Without it no id_token is required, the grant stores no account identifier, and the Home Tab and connect confirmation name the provider only.
- Revoke requests carry the client credentials (`client_id`, plus `client_secret` when declared).
- A rotated refresh token is kept in memory as well as persisted, so a failed or lost write never makes the next refresh replay the old token; a failed persist is logged as an error.
- Only `invalid_grant` (or an undecryptable secret) marks a grant expired: a 5xx or a network failure at the token endpoint, and any status from a resource API, leave it active.

Existing providers (the Google plugin) declare none of the new fields and behave exactly as today.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `plugin-connections`: provider registration accepts `redirectPath`, `tokenParams`, an optional client secret key and an optional account check.
- `user-connections`: the OAuth flow uses the declared redirect path and token parameters, supports public clients, completes without an id_token when no account check is declared, sends client credentials on revoke, never replays a rotated refresh token, and expires a grant only on `invalid_grant` or a decryption failure.

## Impact

- `src/connections/registry.ts` (spec schema), `oauth.ts` (redirect, account check, revoke), `tokenEndpoint.ts` (public-client credentials, token params), `tokens.ts` (in-memory rotated refresh token), `store.ts` (optional `account` on the grant schema — permissive, existing grants unaffected).
- `src/slack/homeTab.ts`, `src/slack/handlers/connections.ts`: account-less wording; new EN/FR strings in `src/i18n/strings/`.
- `src/plugins-sdk/sdk.ts`: the provider spec type the SDK exposes widens (all additions optional) — the external plugin SDK bundle needs regenerating after this lands.
- `docs/plugin-connections.md`: document the new fields.
