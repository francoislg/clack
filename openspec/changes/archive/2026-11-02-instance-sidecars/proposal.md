# Proposal

## Why

An instance that needs a credential-injecting proxy in front of an internal service (for example an MCP server whose backend sits behind an identity-aware proxy) has to hand-build and hand-run that container outside the deploy. Nothing knows the container exists: a credential relocation leaves its hardcoded key path behind, a VM restart or container prune silently removes it, and the scheduled jobs that depend on it fail without anyone being told. A declared, deploy-owned list of sidecars removes the hand-run scripts and the custom proxy code, and isolates each proxy's credential from the app and from the other proxies.

## What Changes

- A per-instance `data/sidecars.json` (zod, fail-fast) lists sidecars by name. Each entry has a `kind`:
  - `googleIap`: a built-in proxy that signs a service-account JWT per request for a service behind an identity-aware proxy.
  - `header`: a built-in proxy that adds one header built from a secret file (API key, bearer token).
  - `custom`: an instance-supplied build folder or pinned image, run under the same fixed policy.
- Built-in proxies forward only to their configured upstream and only for the methods and paths their `allow` list names. They ship as one generic proxy committed to the repo.
- `scripts/gce-deploy.sh` applies the list before swapping the app container:
  - It creates a missing sidecar, recreates one whose definition or image changed, leaves unchanged ones running, and removes sidecars no longer listed.
  - It refuses when a listed credential file is missing.
  - It fails when a sidecar does not become healthy.
- `npm run sidecars` applies the same list to the local Docker for a Clack running on the host.
- Every sidecar runs under a fixed policy that no entry can loosen:
  - one private network per sidecar, joined only by the app container;
  - no Docker socket, no privileged mode, no writable mounts, no ports published beyond loopback (local only);
  - `cap-drop ALL`, `no-new-privileges`, a fixed memory cap, `restart: unless-stopped`.
- **Credential isolation:** a sidecar's credential lives in its own folder under a sidecar secrets directory that is never mounted into the app container.
- **Access token:** each sidecar gets a random access token, stored in the app's secure dir. On a container network the sidecar is reachable only under a network alias that contains the token, and the proxy rejects any request whose `Host` is not that alias. Agent processes that share the app's network cannot use the proxy by IP or container name, and the token works with MCP clients that take only a base URL.
- `mcp.json` reaches a sidecar through `${CLACK_SIDECAR_URL_<NAME>}`, which Clack resolves for where it runs (the token alias on the VM, loopback locally).
- The deploy counts sidecar memory in the app container's memory reserve.

## Capabilities

### New Capabilities

- `instance-sidecars`: the per-instance sidecar list, the built-in proxy kinds, the fixed run policy, credential and network isolation, the access token, how the deploy and the local command apply the list, and how `mcp.json` resolves a sidecar's URL.

### Modified Capabilities

- `docker-deployment`: the deploy applies the instance sidecar list before the container swap, and it counts sidecar memory in the app's memory reserve.

## Impact

- **New code:** `src/sidecars/` (schema, URL and token resolution); a stdlib-only proxy under `src/sidecarProxy/` built into its own small image; `scripts/sidecars/` (pure planner plus the local runner).
- **Changed code:** `src/mcp.ts` (placeholder resolution), `scripts/gce-deploy.sh` and `scripts/gce-common.sh` (apply phase, memory reserve, the app container joining each sidecar network), `Dockerfile` (a `sidecar-proxy` build target), `data/gce.env.example` (`GCE_SIDECAR_SECRETS_HOST_DIR`).
- **Docs:** a new `docs/sidecars.md`, plus updates to `docs/gce-deploy.md`, `docs/credentials-and-sandbox.md` and the CLAUDE.md deploy summary.
- **Operators:** an instance that runs a hand-made proxy moves it into `data/sidecars.json`, copies its credential into the sidecar secrets directory, and switches its `mcp.json` URL to the placeholder. After that, the hand-run container is removed.
- **No runtime dependency** is added; the proxy uses only the Node standard library.
