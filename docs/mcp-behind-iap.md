# Reaching an MCP target behind IAP

When an MCP server talks to an HTTP backend that sits behind Google Cloud
**Identity-Aware Proxy (IAP)** — e.g. a Metabase, Grafana, or internal API
gated by IAP — the MCP itself usually can't get through. Community MCP servers only send the backend's *own* auth (an API key, a
session token); they have no way to add the IAP credential the load balancer
demands. Every request just gets a `302` redirect to a Google sign-in page.

The fix is a tiny **token-injecting reverse proxy** running next to Clack. It
mints the IAP credential for a service account and forwards each request
upstream with that credential attached. IAP validates it and passes the request
to the backend, which still sees the MCP's own API key untouched. The MCP points
at the local proxy instead of the real URL; nothing else changes.

This is generic — it works for any HTTP MCP behind IAP-for-web on an external
HTTPS load balancer. Author the proxy as a small, gitignored sidecar (a
`server.mjs` + `Dockerfile`); the sections below are the full contract —
credential shape, env vars, deployment, and the verification ladder.

## 1. Which IAP credential you need

IAP-for-web accepts two credential shapes, and **which one depends on the IAP
resource's OAuth client**, not on you. Determine the client mode first:

```bash
# Blank oauth2ClientId + an all-zero secret hash ⇒ Google-managed client.
gcloud compute backend-services describe BACKEND_SERVICE --global \
  --format="yaml(iap)"

# Zero clients under the brand also indicates the Google-managed client.
gcloud iap oauth-brands list
gcloud iap oauth-clients list projects/PROJECT_NUMBER/brands/BRAND_ID
```

| Client mode | Credential | `aud` value | How to mint |
|---|---|---|---|
| **Custom OAuth client** | OIDC ID token | the OAuth **client ID** (`…apps.googleusercontent.com`) | metadata server `…/identity?audience=CLIENT_ID`, or `google-auth-library` `getIdTokenClient` |
| **Google-managed client** (default when IAP is enabled without a custom client) | **Self-signed JWT** | the **resource URL** (`https://host/` or `https://host/*`) | sign a JWT with the service account's **own private key** |

> ⚠️ With the Google-managed client, **OIDC ID tokens do not work** — IAP rejects
> every audience form with `401 Invalid JWT audience`. Google's supported path is
> a service-account **self-signed JWT**. This is the common case for a resource
> that was simply toggled behind IAP.

### Self-signed JWT (Google-managed client)

Sign with the SA private key (from a downloaded SA key JSON — no extra API, no
extra IAM role beyond the accessor role in step 2):

- **Header:** `{ "alg": "RS256", "typ": "JWT", "kid": <private_key_id> }`
- **Claims:** `iss` = `sub` = the SA email, `aud` = the resource URL
  (`https://host/*` covers every path), `iat` = now, `exp` = now + 3600 (max).
- **Send as:** `Authorization: Bearer <jwt>` (use `Proxy-Authorization` instead
  if the backend consumes `Authorization` for its own auth — e.g. bearer-token
  APIs; an API-key backend like Metabase, which uses `X-API-KEY`, does not).

## 2. Grant the service account IAP access

The token only proves *identity*; the SA still needs the **IAP-secured Web App
User** role on the resource, or every request returns `403 Access denied`:

```bash
gcloud iap web add-iam-policy-binding \
  --resource-type=backend-services \
  --service=BACKEND_SERVICE \
  --member="serviceAccount:SA_EMAIL" \
  --role="roles/iap.httpsResourceAccessor"
```

Scoping note: `--service=BACKEND_SERVICE` binds the role to *that one resource's*
IAP policy — it is not a project-wide grant. The role name is generic; the
resource scoping comes from the flag.

## 3. Run the proxy beside Clack

The proxy is a dependency-free Node script (`server.mjs`) that signs/mints the
credential, caches it until shortly before expiry, and streams each request
upstream with the credential added. It's driven entirely by env vars, so the
code is generic even though the values are per-deployment:

| Env | Meaning |
|---|---|
| `LISTEN_PORT` | port the proxy listens on |
| `UPSTREAM` | the real IAP-gated base URL, e.g. `https://host` |
| `SA_KEY_FILE` | path to the mounted SA key JSON (self-signed-JWT mode) |
| `IAP_AUD` | override the `aud` claim (default: `UPSTREAM` origin + `/*`) |
| `AUTH_HEADER` | header to carry the bearer (default `authorization`) |
| `READ_ONLY` | `true` rejects data-changing requests at the proxy with `405`, before they reach IAP; adapt its allow rules to the backend's read endpoints |

**On the GCE VM** (Container-Optimized OS — no docker compose), run it as a
container on the shared `clack` docker network so the main container can reach it
by name. Not port-mapped to the host — internal only:

```bash
docker build -t iap-proxy:latest <sidecar-dir>
docker network create clack 2>/dev/null || true
docker run -d --name iap-proxy --network clack --restart unless-stopped \
  -e UPSTREAM=https://host \
  -e SA_KEY_FILE=/secrets/sa.json \
  -v /path/to/secure/auth/<sa-key>.json:/secrets/sa.json:ro \
  iap-proxy:latest
```

The container runs as root so it can read the read-only-mounted key (host-owned,
mode 600). Because it mints the token itself, it needs no port exposure and no
inbound access — only the main container, on the same docker network, talks to it.

## 4. Point the MCP at the proxy

In `data/mcp.json`, set the MCP's base URL to the proxy's in-network address and
keep the backend's own auth as-is (Metabase shown as the example):

```json
"metabase": {
  "package": "@jerichosequitin/metabase-mcp",
  "version": "1.1.6",
  "env": {
    "METABASE_URL": "http://iap-proxy:8000",
    "METABASE_API_KEY": "${METABASE_API_KEY}",
    "METABASE_READ_ONLY_MODE": "true"
  }
}
```

`mcp.json` hot-reloads when `claudeCode.watchMcpConfig` is on — no restart.

## 5. Verify — the status ladder

Curl the proxy from inside the `clack` network and read the code:

```bash
docker run --rm --network clack curlimages/curl:latest -s -o /dev/null \
  -w "%{http_code}\n" http://iap-proxy:8000/PATH
```

| Code | Meaning |
|---|---|
| `302` → accounts.google.com | no credential reached IAP (proxy not injecting) |
| `401 Invalid JWT audience` | credential sent but wrong shape/aud (wrong client mode — see step 1) |
| `403 Access denied. For user SA_EMAIL` | credential **accepted**; the SA just lacks the accessor role (do step 2) |
| `200` | working end to end |

Reaching `403` with your SA named in the body is the key milestone — everything
but the IAM grant is correct.

## Notes

- **Token lifetime:** IAP caps JWT/OIDC lifetime at 3600s. The proxy refreshes a
  few minutes before expiry; a long-lived MCP session stays valid.
- **No VPC changes.** This keeps IAP as the enforcement boundary and touches only
  the caller side (one IAM binding + the proxy). It does not require VPC peering,
  firewall changes, or an IAP TCP tunnel — alternatives that either reopen the
  network or bypass IAP entirely.
- **Alternative for a GCE-VM backend:** if the target is a GCE VM (not just an
  HTTPS LB), an IAP **TCP tunnel** (`gcloud compute start-iap-tunnel … 3000`,
  `roles/iap.tunnelResourceAccessor`, plus a firewall rule opening the port to
  IAP's TCP-forwarding source range, listed in Google's IAP documentation) is a
  no-proxy option, at the cost of a production firewall
  change and keeping a tunnel process alive.
