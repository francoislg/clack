## ADDED Requirements

### Requirement: oauthClientCredentials kind mints and renews an OAuth app token

An `oauthClientCredentials` sidecar SHALL read `clientId` and `clientSecret` from its credential file, request an access token from the entry's `tokenUrl` with the `client_credentials` grant and the entry's `scope`, and send it as a bearer token in the configured header (default `authorization`) with each forwarded request. It SHALL hold one token at a time and request at most one at a time.

#### Scenario: Token requested on first use and reused

- **WHEN** two allowed requests are forwarded while the cached token is valid
- **THEN** the proxy requests one token and sends it with both requests

#### Scenario: Token renewed before it expires

- **WHEN** an allowed request is forwarded and the cached token expires within a day, or within half its lifetime when that is shorter
- **THEN** the proxy requests a new token before forwarding

#### Scenario: Upstream rejects the token

- **WHEN** the upstream answers 401 to a forwarded request
- **THEN** the proxy passes the 401 through and requests a new token for the next request

#### Scenario: Token endpoint fails

- **WHEN** the token request fails or returns no access token
- **THEN** the proxy answers 502 without contacting the upstream and logs the reason, never the secret
