# Design

## Context

The connection engine (`src/connections/`) has one provider shape: `registry.ts` validates it, `oauth.ts` runs connect/complete/revoke against the constant `REDIRECT_URI = "http://127.0.0.1"`, `tokenEndpoint.ts` always adds `client_id` and `client_secret` (and throws when either is missing), and `checkAccount` returns null when there is no id_token, which aborts the connect. `tokens.ts` refreshes with single-flight per connection and persists a rotated refresh token through `updateConnectionSecret`; on a failed write it only warns, and the next refresh decrypts the stored (old) token. The grant schema in `store.ts` requires `account: string`, and three Home Tab / modal strings interpolate it.

The motivating provider (see proposal.md — Why) revokes the whole grant when an already-rotated refresh token is presented, so that last path turns a transient disk error into a forced reconnect.

## Goals / Non-Goals

**Goals:**
- Every new provider field is optional; a spec without them produces byte-identical requests to today.
- A rotated refresh token is never replayed within one process.

**Non-Goals:**
- A userinfo/whoami account lookup.
- Dynamic client registration or provider metadata discovery: the plugin declares endpoints and the client id.
- Surviving a process crash between the token response and the store write (see Risks).

## Decisions

### Optional `account` instead of a userinfo endpoint
Without an `account` block, `completeConnect` skips the id-token check and stores the grant with no `account`. The resource server enforces its own authorization, so the account identifier is display-only for such providers. A userinfo endpoint would add a second provider-specific contract (URL, response field, auth) for a label.
*Alternative*: store the provider label in `account`. Rejected — it would read "connected as Acme" and lie about what the field means.

The grant schema makes `account` optional (permissive reader, existing grants unaffected). The Home Tab and connect confirmation use new `…_no_account` string variants (EN + FR) when it is absent.

When `account` **is** declared, a missing id_token keeps failing the check (and revoking), as today.

### Redirect URI from the spec
A helper `redirectUri(spec)` returns `http://127.0.0.1` + `redirectPath ?? ""`; the consent link and the code exchange both use it, so they always match. The pending entry needs no extra field because the spec is re-read on completion. `parseRedirect` already reads `code`/`state` from the query whatever the path; it stays path-agnostic — the single-use `state` bound to the user is the security check, not the path.

### Public clients in `clientCredentials`
`clientCredentials` returns `{ clientId, clientSecret?: string }`: it requires the secret only when `clientSecretKey` is declared. `postTokenEndpoint` sets `client_secret` only when present. `postRevoke` gains the provider key so it can add the same credentials to the revoke body (RFC 7009 expects client authentication; Google ignores the extra fields).

### `tokenParams` applied after standard fields, reserved names refused
`postTokenEndpoint` appends `tokenParams` to the body for both grant types. The registry's zod schema refuses a token parameter named `grant_type`, `code`, `code_verifier`, `redirect_uri`, `refresh_token`, `client_id` or `client_secret`, so a declaration can't silently override the flow.

### Rotated refresh token held in memory
`tokens.ts` keeps a `Map<connectionKey, string>` of the latest rotated refresh token. `refresh` prefers it over decrypting the store; a successful persist leaves it in place (harmless — same value). A failed persist logs at error level. The entry is dropped wherever the stored secret is replaced or removed: `forgetConnectionTokens` (called by `completeConnect` and `revokeConnection`) and on `invalid_grant`. A feature edit calls `forgetAccessToken`, which drops only the cached access token and keeps the rotated refresh token, since the stored secret is unchanged. Without the drop, a reconnect would be shadowed by the previous grant's rotated token.
*Alternative*: retry the write until it succeeds. Rejected — it blocks the turn on disk health and still loses the token on a crash.

### Expiry only on `invalid_grant`
This is today's behavior in `tokens.ts` (a non-`invalid_grant` `TokenEndpointError` is rethrown) and `fetch.ts` (no status marks a grant). The change pins it with tests for 503, timeout and resource-API 401/503, because the MCP change relies on it.

## Risks / Trade-offs

- [Crash between token response and store write loses the rotated token → the next refresh replays the old one → the provider revokes the grant] → The window is one local file write; the user sees Reconnect in the Home Tab. Accepted.
- [Two processes refreshing the same connection would replay each other's tokens] → Clack runs one process per data directory; single-flight is per process by design.
- [Public clients have no secret to protect the token endpoint] → PKCE S256 already binds the code to the verifier; refresh tokens stay encrypted at rest.
- [Optional `account` hides who connected in the Home Tab] → Only for providers that opt out; the Slack user is the grant's key either way.
