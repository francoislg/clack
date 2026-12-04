# Instance sidecars

A sidecar is a small container that sits between Clack and one external service, holds that service's credential, and adds it to each request. Clack never sees the credential: an MCP server in `data/mcp.json` points at the sidecar instead of the service. The deploy (`scripts/gce-deploy.sh`) and the local command (`npm run sidecars`) both apply the same list, `data/sidecars.json`.

## The list file

`data/sidecars.json` is an object keyed by sidecar name. A name is 1 to 24 lowercase letters, digits and hyphens, starting with a letter. The file is parsed through a fail-fast zod schema (`src/sidecars/schema.ts`): an invalid entry stops the deploy, the local command and Clack's boot, naming the entry and the field. With no file, the instance has no sidecars, and applying the list removes any managed sidecar.

```json
{
  "metabase-iap": {
    "kind": "googleIap",
    "port": 8100,
    "upstream": "https://metabase.acme.example",
    "allow": ["GET *", "POST /api/dataset*", "POST /api/card/*/query*"],
    "credential": "sa.json"
  },
  "acme-api": {
    "kind": "header",
    "port": 8101,
    "upstream": "https://api.acme.example",
    "allow": ["GET /v2/*"],
    "credential": "token",
    "header": "Authorization",
    "format": "Bearer {secret}"
  }
}
```

Every entry has a `kind` and a `port` (the port the sidecar listens on).

### Kinds

- **`googleIap`**: signs a service-account JWT for a backend behind Identity-Aware Proxy. `credential` names the service-account key JSON. The audience is `upstream` followed by `/*` unless `audience` is set; the header is `authorization` unless `authHeader` is set. A JWT lives one hour and is re-signed five minutes before it expires. Granting the service account access is covered in [`docs/mcp-behind-iap.md`](mcp-behind-iap.md).
- **`header`**: adds one header, named by `header`, whose value is `format` with `{secret}` replaced by the trimmed content of the `credential` file. Any value the client sent for that header is replaced.
- **`oauthClientCredentials`**: sends an OAuth app's access token, minted with the `client_credentials` grant. `credential` names a JSON file `{ "clientId": "…", "clientSecret": "…" }`; `tokenUrl` (https) is the token endpoint and `scope` is sent verbatim (Linear: `"read,write"`). The token is requested with HTTP Basic client authentication on first use, kept in memory, sent as `Bearer <token>` in `authHeader` (default `authorization`), and renewed a day before it expires, or at half its lifetime when that is shorter. One token request runs at a time. When the upstream answers 401, the proxy passes it through and drops that token, so the next request gets a new one. A failed token request answers 502 and logs the endpoint's status and the start of its body. Setup for Linear: [`docs/linear-integration.md`](linear-integration.md).
- **`custom`**: runs an image of your own under the same policy. Give exactly one of `build` (a folder under `data/sidecars/`, built as `clack-sc-<name>:<content hash>`) or `image` (a reference with a tag other than `latest`, or a digest). `credential` is optional; with one, the container runs as the container user (`1001:1001` on the VM), the only user that can read the credential folder.

### Allow rules

The built-in kinds forward a request only to `upstream` (an origin: scheme, host and optional port, no path), and only when its method and path match one of the `allow` rules, `"<METHOD> <path glob>"` with `*` matching anything (`*` as the method matches any method). Anything else gets 405 without contacting the upstream. A path with dot segments (`..`, `.`, or their encoded forms) or an encoded slash or backslash gets 400. The `Host` header never changes where the proxy forwards.

## Fixed run policy

No entry field changes how a sidecar runs. Every sidecar container has all capabilities dropped, `no-new-privileges`, a read-only root filesystem with a tmpfs `/tmp`, a memory cap (`SIDECAR_PROXY_MEM_MB`, default 128 MB), and `restart: unless-stopped`. It never mounts the Docker socket, never runs privileged, never uses host networking, and has no writable mount. On the VM the built-in kinds, and a custom kind with a credential, run as the container user (`1001:1001`).

A sidecar's mounts are all read-only: its entry (`/run/clack/entry.json`), its access token (`/run/clack/token`) and its own credential folder (`/run/clack/secrets/`).

## Credentials

Credential files live in the sidecar secrets directory, one folder per sidecar: `<sidecar secrets dir>/<name>/<credential>`. That directory is mounted into its own sidecar only, never into the app container. A missing credential file stops the apply, naming the path.

- On the VM, it is `GCE_SIDECAR_SECRETS_HOST_DIR` in `data/gce.env`, required as soon as the list names a sidecar. It must be absolute and lie outside the data directory and outside `GCE_SECURE_HOST_DIR`.
- Locally, it is `CLACK_SIDECAR_SECRETS_DIR`, default `./secure-sidecars` (gitignored), refused when it overlaps `data/` or `CLACK_SECURE_DIR`. Agent file tools are denied that directory, like `CLACK_SECURE_DIR`.

Changing a credential file recreates its sidecar on the next apply.

## Networks and the access token

Each sidecar has its own Docker network, `clack-sc-<name>`, which only the app container also joins. Sidecars can't reach each other, and the Playwright sidecar and the service launcher can't reach any of them.

Each sidecar also has a random access token (128 bits, hex) in `<secure dir>/sidecar-tokens/<name>`, created when missing and kept across deploys. On its network the sidecar answers only under the alias `sc-<name>-<token>`; a built-in proxy answers 401, contacting nothing, to a request whose `Host` is neither that alias nor carries the token in `x-clack-sidecar-token`. A process that learns the sidecar's IP or container name still can't use it.

## Pointing mcp.json at a sidecar

Use the placeholder `${CLACK_SIDECAR_URL_<NAME>}`, where `<NAME>` is the sidecar name upper-cased with hyphens as underscores. It resolves in a stdio server's `env` and in an http/sse server's `url` and `headers`:

```json
"metabase": {
  "package": "@jerichosequitin/metabase-mcp",
  "version": "1.1.6",
  "env": {
    "METABASE_URL": "${CLACK_SIDECAR_URL_METABASE_IAP}",
    "METABASE_API_KEY": "${METABASE_API_KEY}"
  }
}
```

In the app container (`CLACK_SIDECAR_NETWORK=container`, set by the deploy) it resolves to `http://sc-<name>-<token>:<port>`; on the host, to `http://127.0.0.1:<port>`. The token is registered for redaction, so logs and tool results show it scrubbed. An unknown name, or a missing token in container mode, fails boot, naming the server and the placeholder.

## Applying the list

Both commands create a missing sidecar, recreate one whose entry, credential or image changed (a hash in the `clack.sidecar-hash` label), leave an unchanged running sidecar alone, and remove every managed `clack-sc-*` container and network no longer listed. They then wait up to 60 seconds for every sidecar to report healthy (or to stay running 5 seconds, for a custom image without a healthcheck), and fail naming the sidecar and its `docker logs` command.

- **VM**: `scripts/gce-deploy.sh` applies the list before stopping the old container, so a failure leaves the bot running. It first refuses when the VM's `data/sidecars.json` differs from the local one (push or pull it with `scripts/gce-push.sh` / `scripts/gce-pull.sh`), builds the proxy image `clack:sidecar-proxy-<hash>` with Cloud Build when Artifact Registry lacks it, and then starts the app container joined to every sidecar network. The memory reserve grows by `SIDECAR_PROXY_MEM_MB` per sidecar. The logic is `scripts/sidecars/vm.ts`.
- **Local**: `npm run sidecars` (`scripts/sidecars/local.ts`) applies the list to the local Docker and publishes each sidecar on `127.0.0.1:<port>` only, so Clack running on the host reaches it. In this mode the proxy accepts loopback requests without the token: any local process can use the sidecar.

## Moving a hand-run proxy to a sidecar

1. Copy its credential into `<sidecar secrets dir>/<name>/` on the VM (`sudo install -D -m 0600 -o 1001 -g 1001 <key> <dir>/<name>/sa.json`).
2. Set `GCE_SIDECAR_SECRETS_HOST_DIR` in `data/gce.env`.
3. Add the entry to `data/sidecars.json`, with `allow` rules covering what the MCP server calls, and push it: `scripts/gce-push.sh`.
4. Point the server in `data/mcp.json` at `${CLACK_SIDECAR_URL_<NAME>}` and push it with `--overwrite data/mcp.json`.
5. Deploy. Check from the app container that the sidecar answers (`/api/health` through the placeholder URL returns 200) and that a request by container name gets 401.
6. Remove the hand-run container.
