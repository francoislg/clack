## Why

A remote MCP server that takes an OAuth app token (Linear's `mcp.linear.app`, with the Clack
OAuth app) needs a token minted with the app's client ID and secret through the
`client_credentials` grant. Those tokens expire (Linear: 30 days) and come with no refresh
token, so a fixed header in `data/mcp.json` or a `header` sidecar breaks when the token lapses.
Linear has been running on a personal API key because nothing renewed the app token.

## What Changes

- A built-in sidecar kind `oauthClientCredentials`: its credential file holds `clientId` and
  `clientSecret`; the proxy requests an access token from the entry's `tokenUrl` with the entry's
  `scope`, sends it as a bearer token with every forwarded request, renews it before it expires,
  and drops it when the upstream answers 401 so the next request gets a fresh one.
- The proxy's credential header becomes asynchronous, so a kind can fetch its credential.
- `docs/linear-integration.md` describes the OAuth app through this sidecar.

## Capabilities

### Modified Capabilities

- `instance-sidecars`: adds the `oauthClientCredentials` kind.

## Impact

- `src/sidecars/schema.ts`, `src/sidecarProxy/` (new token client, async credential header).
- Deploy scripts treat it like the other built-in kinds (they branch on `custom` only).
- Docs: `docs/sidecars.md`, `docs/linear-integration.md`.
