# Design

## Context

See proposal.md (Why). Today:

- **What the deploy owns.** `scripts/gce-deploy.sh` owns exactly two extra containers: the Playwright sidecar and the service launcher, both gated on the tester being enabled. It decides what to run from the local `data/config.json` (`read_tester_enabled` and siblings in `scripts/gce-common.sh`, which run `node -e` over the local copy).
- **Credentials on the VM.** The app container mounts the whole secure host dir (`GCE_SECURE_HOST_DIR`). The deploy must not write under the VM's data directory.
- **Placeholders in `mcp.json`.** `src/mcp.ts` already resolves two Clack placeholders there: `${CLACK_SESSION_DOWNLOADS_DIR}` (stdio `env` and http `headers`, per session) and `${CLACK_CONNECTION_TOKEN}`. Other `${NAME}` values come from the process environment.
- **The MCP client constrains token transport.** The Metabase MCP server builds request URLs with `new URL(path, METABASE_URL)` and an absolute `path`, so any base path is dropped. It calls `fetch`, which rejects a URL with `user:pass@`. Of everything it sends, only the host and port are ours to choose.
- **The hand-run proxy to replace.** It lives in the gitignored `data/docker/metabase-iap/` (Node stdlib, a self-signed service-account JWT, metabase-specific read-only rules) and is started by `run.sh`. Because it sits inside `data/docker/`, the tools-overlay hash covers it, so editing the proxy rebuilds the tools image.

## Goals / Non-Goals

**Goals**

- A sidecar becomes one entry in a file: no custom code, no hand-run script.
- The app, the browser sidecar and other sidecars cannot read a sidecar's credential or use a sidecar they don't own.
- The same `mcp.json` works on the VM and locally.

**Non-Goals**

- On-demand start or sleeping idle sidecars (no field reserved).
- Per-entry memory, writable or persistent state, extra networks, published ports on the VM.
- Replacing the per-instance tools overlay (`Dockerfile.custom`) or unifying `docker-compose.tester.yml` with the deploy.
- Upstream health: a sidecar is healthy when it answers locally, not when its upstream does.

## Decisions

### D1. A separate `data/sidecars.json`, read from the local tree

The deploy reads the local copy, like it reads `data/config.json` for the tester today, and refuses when the VM copy's hash differs. Clack reads the VM copy at boot to resolve placeholders, so the file travels through `gce-push.sh` like `mcp.json`.

- **Alternative: inside `config.json`.** Rejected: the VM's `config.json` changes live from the Home tab, and what runs on the VM should change only through a deploy.
- **Alternative: the deploy applies the VM copy.** Rejected: every other deploy input is local, and a refusal on divergence gives the same guarantee without a second source of truth.

### D2. Kinds over Compose or free-form run specs

The `kind` field picks a built-in image. `custom` brings its own image but gets no run options. Compose, or labels in a Dockerfile, would let an entry ask for the Docker socket, host networking or writable mounts, which is the hole the tester service launcher closed. Fixed policy (spec: Fixed run policy) is the point of the design. The memory cap is 128 MB per sidecar (`SIDECAR_PROXY_MEM_MB` in `scripts/gce-common.sh`, beside `LAUNCHER_MEM_MB`); the built-in proxy uses about 40 MB.

### D3. One proxy program, built as a target of the app Dockerfile

`src/sidecarProxy/` is plain TypeScript using Node builtins, `zod` (which has no dependencies of its own) and the shared entry schema `src/sidecars/schema.ts`, so the entry file it reads is parsed through the same zod schema as everywhere else. A guard test fails when it imports anything else. The app `Dockerfile` gains a `sidecar-proxy` target: `FROM node:22-alpine`, copying only `dist/sidecarProxy/`, `dist/sidecars/schema.js` and `node_modules/zod` from the build stage, with `USER node` and `HEALTHCHECK` against `/__healthz`.

- **Tag.** The deploy tags the image `sidecar-proxy-<hash>`, where the hash covers `src/sidecarProxy/**`, `src/sidecars/schema.ts` and the whole `Dockerfile` (any Dockerfile edit rebuilds the proxy and recreates the built-in sidecars). It skips the build when that tag exists in Artifact Registry, mirroring the tools image.
- **Local.** `docker build --target sidecar-proxy .`
- **Alternative: run the proxy from `clack:latest` with a different command.** Rejected: every app deploy would change the image and recreate every proxy, and each proxy would carry the whole app and its tools.
- **Alternative: a hand-written `.mjs` outside `src/`.** Rejected: it would escape lint, typecheck and tests.

The proxy keeps today's JWT logic and generalizes the read-only guard into the entry's `allow` rules. The metabase-specific rules become config (`"GET *"`, `"POST /api/dataset*"`, `"POST /api/card/*/query*"`).

### D4. The token travels in the hostname

Every client sends a host and port, whatever else it can't do. So the deploy attaches the sidecar to its network with the alias `sc-<name>-<token>`, a valid DNS label at 128-bit hex: `sc-` plus the name plus 32 hex characters, so names are capped at 24 characters. The proxy compares the request's `Host`, minus the port, with that alias, in constant time.

- **What it blocks.** A process that finds the container by IP or by its container name gets 401. Docker's embedded DNS cannot be enumerated, so the alias is known only to whoever is given the resolved URL.
- **`x-clack-sidecar-token` header.** Accepted too, for http MCP entries that can set headers.
- **Loopback.** Accepted only when the local runner starts the proxy with `CLACK_SIDECAR_ALLOW_LOOPBACK=1`. On the VM a forged `Host: 127.0.0.1` is rejected.
- **Alternatives rejected:**
  - path prefix (dropped by `new URL`);
  - URL userinfo (rejected by `fetch`);
  - network isolation alone (agent processes share the app container's network namespace).

Where tokens live:

- **File.** `<secure dir>/sidecar-tokens/<name>`, created on the VM over SSH when missing (`head -c 16 /dev/urandom | od`-style hex), mode `0600`, owned by the app UID. It sits outside the data directory, so the deploy's no-write rule holds.
- **Mounts.** The app sees it through its existing secure mount. The sidecar gets the single file read-only at `/run/clack/token`.
- **Rotation.** Delete the file and redeploy.

### D5. Credentials and networks

- **Credentials.** `GCE_SIDECAR_SECRETS_HOST_DIR` (new, required only when the list is non-empty) must lie outside both `REMOTE_DATA_DIR` and `GCE_SECURE_HOST_DIR`; the same `path_within` checks as the secure dir enforce this. Each sidecar mounts only `<dir>/<name>/` read-only at `/run/clack/secrets/`. Locally the directory is `CLACK_SIDECAR_SECRETS_DIR` (default `./secure-sidecars`), and the credential guard's read-deny list gains it.
- **Networks.**
  - Each sidecar gets a bridge network `clack-sc-<name>`, not `--internal`, because the proxy needs egress to its upstream.
  - The sidecar joins only that network. The app container joins all of them.
  - The deploy switches the app container from `docker run` to `docker create`, then `docker network connect` per sidecar network, then `docker start`. The app's first MCP connection can then never race a missing network attachment, and the step doesn't depend on Docker supporting multiple `--network` flags.

### D6. A pure planner shared by the deploy and the local command

`scripts/sidecars/plan.ts` takes the parsed list plus the observed state (managed containers with their `clack.sidecar-hash` label, networks, the credential files' SHA-256 values, token presence) and returns ordered actions: create token, create network, (re)create container, remove container or network.

- **The hash.** `clack.sidecar-hash` covers the entry, the image reference and the credential file hashes, so a rotated key recreates the sidecar.
- **The VM.** The deploy gathers the state over one SSH call, runs the planner locally, and ships the resulting command script over the next SSH call, the same shape as the existing remote blocks.
- **Local.** `scripts/sidecars/local.ts` gathers and applies with the Docker CLI (`execFile`, no shell).
- **Health.** Both wait for each sidecar's Docker health (or `running` for 5 seconds when a `custom` image has no `HEALTHCHECK`), up to 60 seconds.

The planner is unit-tested with no Docker. The runners are thin.

### D7. Clack-side resolution

`src/sidecars/config.ts` parses `data/sidecars.json` (fail-fast, the same schema the scripts import). `src/mcp.ts` resolves `${CLACK_SIDECAR_URL_<NAME>}` when it loads `mcp.json`: in stdio `env` values, http/sse `url` and `headers`.

- **Where Clack is running.** `CLACK_SIDECAR_NETWORK=container`, set by the deploy, selects the alias form. Absent, it means the host form.
- **Errors.** An unknown name fails boot, naming the server.
- **Redaction.** The token is passed to `registerSecret` as soon as it is read, so the redactor covers logs, tool results and the persisted transcripts.
- **Agent env.** The resolved URL appears only in the MCP server's own environment. `buildAgentEnv` never sees `mcp.json` values.

## Risks / Trade-offs

- **[An agent reads the MCP server's environment and learns the alias]** → Reading `/proc/<pid>/environ` is already denied by the worker Bash guard, and the credential guard covers the secure dir that holds the token. A query-mode agent has no Bash. The upstream's own credential (for example the Metabase API key) is still required behind the proxy. Residual: a guard bypass that reads another process's environment would expose it; that is the same exposure the API key already has.
- **[The planner's view drifts from Docker's actual state]** (manual `docker rm`, edits) → The label hash is compared on every apply, and a missing container is recreated. Only `clack-sc-*` names are ever removed.
- **[A deploy whose sidecar is unhealthy blocks every app deploy]** → That's intended: the sidecar apply runs before the swap, so the old app keeps running. Removing or fixing the entry unblocks it.
- **[24-character name limit]** → Validation rejects longer names with a message that gives the limit.
- **[Local mode has no access control]** → Documented. Anything on the developer's machine can already reach loopback. Running Clack in Docker locally gives the VM's isolation.
- **[The sidecar proxy image tag diverges from the commit]** → The tag is a content hash of the proxy sources, so the same sources always mean the same image, which is what "recreate only with cause" needs.

## Migration Plan

For an instance that runs a hand-made proxy (the docs walk through it):

1. Add the entry to `data/sidecars.json`, set `GCE_SIDECAR_SECRETS_HOST_DIR` in `data/gce.env`, and copy the key into `<dir>/<name>/` on the VM. Copy, don't move, when something else reads the key too.
2. In `mcp.json`, replace the hardcoded URL with `${CLACK_SIDECAR_URL_<NAME>}`. Push both files with `gce-push.sh`.
3. Deploy. The new sidecar comes up healthy before the swap, and the app starts attached to it.
4. Confirm a Metabase-backed job, then `docker rm -f` the hand-run container and retire its folder from `data/docker/`, which also stops it from changing the tools-overlay hash.

**Rollback:** restore the old `mcp.json` URL and rerun the old `run.sh`. An empty or absent `data/sidecars.json` removes every managed sidecar on the next deploy.
