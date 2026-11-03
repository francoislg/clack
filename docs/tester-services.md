# Per-repo tester services

Tester runs ("test this PR") execute inside the main Clack container, which has no
database and no Docker CLI. This feature lets a repository declare the service
containers its tester runs need (MySQL, Redis, …), so full-stack PRs can be tested
against a real backend instead of a hand-mocked API surface. A **run service** is
provisioned for one run and torn down when it ends; a **shared service** (see
[Shared services](#shared-services)) lives for the whole process and serves every run
that references it, each run isolated in its own slot.

Fully inert until BOTH an operator configures the control plane (config keys below)
AND a repo declares services.

## Declaring services

`data/configuration/<repo>/tester_services.json` (two-tier resolution — a
`default_configuration` copy works too). Validated fail-fast: an **absent** file means
no services (the normal path); an **invalid** file **aborts the run** before anything
is acquired — a tester silently missing its database wastes the whole run.

```json
{
  "services": [
    {
      "name": "mysql",
      "image": "mysql:8",
      "memoryMb": 384,
      "port": 3306,
      "env": { "MYSQL_ROOT_PASSWORD": "root", "MYSQL_DATABASE": "acme_test" },
      "args": ["--innodb-buffer-pool-size=64M", "--performance-schema=OFF"],
      "tmpfs": ["/var/lib/mysql"]
    },
    { "name": "redis", "image": "redis:7", "memoryMb": 64, "port": 6379 }
  ]
}
```

- `name` — `[a-z0-9-]+`, unique within the file. The container name is derived and
  never configurable: `clack-svc-<repo>-<name>`, which is also its DNS hostname on the
  `clack-svc` docker network.
- `image` — must appear (exact match) in `tester.serviceImageAllowlist`.
- `memoryMb` — required; becomes a hard `--memory`/`--memory-swap` cap on the container.
- `port` — the container port the app connects to; also the TCP readiness probe target.
- `tmpfs` — absolute container paths mounted as tmpfs (in-memory, wiped on stop). Use
  it for data dirs so every run starts empty and teardown is free.

An entry can instead reference a shared service (below) with only `name` and `shared`.

## Shared services

Shared services are declared once, workspace-wide, in
`data/configuration/tester_shared_services.json` (two-tier resolution, validated
fail-fast). Each entry takes the run-service fields plus an optional
`slotIsolation: "mysql" | "redis"`:

```json
{
  "services": [
    {
      "name": "mysql",
      "image": "mysql:8",
      "memoryMb": 768,
      "port": 3306,
      "slotIsolation": "mysql",
      "args": ["--innodb-buffer-pool-size=128M", "--performance-schema=OFF"],
      "tmpfs": ["/var/lib/mysql"]
    },
    { "name": "redis", "image": "redis:7", "memoryMb": 64, "port": 6379, "slotIsolation": "redis" }
  ]
}
```

A repo uses one through a reference entry in its `tester_services.json`; the service
appears to that repo's runs under the entry name. An unknown reference aborts the run.

```json
{ "services": [{ "name": "db", "shared": "mysql" }, { "name": "cache", "shared": "redis" }] }
```

- **Containers**: `clack-svc-shared-<name>`, or `clack-svc-shared-<name>-s<N>` for a
  redis-isolated service (one container per slot `1..maxConcurrent`). The repo name
  `shared` is reserved, so `clack-svc-<repo>-*` never overlaps this namespace, and a
  shared service name may not end in `-s<digits>`.
- **Lifetime is per process**: the boot sweep removes every `clack-svc-shared-*`
  container, then a background warm-up ensures every declared shared service (every slot
  instance for redis-isolated ones) without blocking boot; a warm-up failure is logged.
  Each run start ensures the shared services it references again. Run teardown never
  touches shared containers.
- **Reuse or recreate**: each container carries a `clack.settings` label, the sha256 of
  its declared settings. Ensure reuses a container that is running, has a matching label
  and accepts TCP. Otherwise it recreates it only when no other tester run is active;
  while another run is active, a settings mismatch reuses the container with a warning,
  and a stopped or unreachable container fails the run.
- **Slots**: every run holds the lowest free slot number in `1..maxConcurrent`, global
  across repos, so two repos sharing one MySQL never share a slot. A repo that declares
  any run service runs one at a time (its container names are per repo); a repo that
  only references shared services has no per-repo limit beyond the slot cap.
- **MySQL isolation** (`slotIsolation: "mysql"`): Clack generates the root password
  when it creates the container and keeps it only in memory; it never reaches the
  tester. At run start it connects as root, drops and recreates database `tester_s<N>`,
  and sets user `tester_s<N>` to a fresh random password with privileges on
  `tester_s<N>.*` only. A mysql-isolated service must not set `MYSQL_ROOT_PASSWORD` or
  `MYSQL_DATABASE` in `env`.
- **Redis isolation** (`slotIsolation: "redis"`): at run start Clack runs `FLUSHALL` on
  the slot's own container, `clack-svc-shared-<name>-s<N>`.
- **Budget**: `servicesBudgetMb` covers the run's run services plus every declared shared
  service, since shared services stay resident; a redis-isolated service counts
  `maxConcurrent` times.
- **Prompt**: the TEST SERVICES section marks run services as fresh and torn down when
  the run ends, and shared services as shared with other runs with the slot's data reset
  for this run, plus the slot's MySQL database, user and password or the slot's Redis
  host.
- **Launcher**: shared containers are created with `Labels`, which the service launcher
  accepts only once it is redeployed; until then shared creates are refused and run
  services are unaffected.

## Config keys (`config.tester`)

| Key | Meaning |
|---|---|
| `dockerProxyUrl` | URL of the service launcher: `http://clack-svc-launcher:2375` on the VM, `http://localhost:2375` locally. Workspace-wide. Required only when a repo declares services. |
| `servicesBudgetMb` | Ceiling on Σ `memoryMb` of a run's run services plus every shared service. Runs declaring more abort before provisioning. The deploy scripts reserve this amount out of the clack container's memory cap and pass it to the launcher as `LAUNCHER_BUDGET_MB`, so budget, reserve and launcher limit always match. |
| `serviceImageAllowlist` | Exact-match list of images services may run (e.g. `["mysql:8", "redis:7"]`). The deploy passes it to the launcher as `LAUNCHER_IMAGE_ALLOWLIST`; the launcher enforces its own copy, so an image runs only once a deploy has carried it there. |

## Run lifecycle

1. `tester_services.json` (and the shared file, when the repo references it) is loaded
   and resolved.
2. Tester gate claims a numbered slot (refused when every slot is held, or when the repo
   declares run services and already has an active run).
3. Guards run (allowlist, budget, launcher configured).
4. Provisioning (all-or-nothing): for run services, stale `clack-svc-<repo>-*`
   containers removed → image pulled if missing → container created (memory caps, tmpfs,
   `clack-svc` network) → started → TCP-probed until ready (60 s per service). Shared
   services are ensured, then the slot's data is reset. Any failure removes the run
   services and the shared container whose creation failed (shared containers already
   ensured stay) and aborts the run with a clear thread error; nothing was acquired yet.
   The workspace owner is also DMed (`tester.services_owner_alert`, best-effort) — the
   requester may not be the operator, so an infra failure (e.g. a service OOM-killed for
   an under-provisioned `memoryMb`) shouldn't go unnoticed.
5. The tester prompt gains a TEST SERVICES section (name, host, port, image, slot
   credentials) and the repo's `test_instructions.md` tells the tester how to wire the
   app (env overrides, migrations, seeds — seeding stays repo-side).
6. Teardown of the run services runs in the same `finally` as the slot release, on every
   exit path (success, failure, timeout, cancellation); shared containers keep running.
   Teardown errors are logged, never thrown. A graceful shutdown waits for this teardown
   before exiting.
7. At boot, before Slack connects, every `clack-svc-shared-*` container and every
   configured repo's `clack-svc-<repo>-*` containers are removed
   (`removeOrphanedServices`, best effort, bounded to 10 s): no tester run is live at
   boot, so any such container is left over from a killed process. The launcher's
   own container, `clack-svc-launcher`, is outside every repo's namespace and is never
   touched; containers of a repo no longer in the config are left in place. The next run's
   stale cleanup still catches anything the boot sweep missed.

## Control plane & security model

Containers are managed through the service launcher (`src/serviceLauncher/`), a small
Node HTTP server that runs as the `clack-svc-launcher` sidecar from the app image of the
deployed revision (`node dist/serviceLauncher/main.js`), with the docker socket mounted.
`scripts/gce-deploy.sh` deploys it beside `clack-playwright` when `tester.enabled` is
true, recreates it when the app image, the allowlist or the budget changes (label
`clack.launcher-config`), and removes it when the tester is disabled. Defense in depth:

- The launcher answers only the Docker API calls `src/tester/services.ts` makes: ping,
  image inspect and pull, and create/start/stop/remove/inspect/list of `clack-svc-*`
  containers. Everything else (inspecting `clack`, exec, volumes, …) is refused with
  403 before it reaches the daemon, and the container list it returns holds only
  `clack-svc-*` containers.
- Every create is validated against the request body: name in the `clack-svc-` namespace,
  image in the launcher's own allowlist, `Memory` and `MemorySwap` set, equal, and within
  its own budget alongside the existing service containers, network `clack-svc`,
  `SecurityOpt` exactly `["no-new-privileges"]`. Only `Image`, `Env`, `Cmd`, `Labels` and
  `HostConfig.{Memory, MemorySwap, NetworkMode, Tmpfs, SecurityOpt}` are accepted;
  binds, mounts, privileged mode, capabilities, devices, ports and namespace modes are
  refused with the field named.
- The allowlist and budget come from the launcher's own environment
  (`LAUNCHER_IMAGE_ALLOWLIST`, comma-separated; `LAUNCHER_BUDGET_MB`), set by the deploy
  from the local config's `tester.serviceImageAllowlist` and `tester.servicesBudgetMb`
  — never from requests or the app container.
- Three networks split the traffic: `clack` carries the app and Playwright (which
  reaches the app under test at `appHost: clack`); `clack-ctl` carries the app and the
  launcher; `clack-svc` carries the app and the service containers. Playwright reaches
  neither the launcher nor the services. The launcher is never port-mapped to the host
  on the VM.
- Only core lifecycle code (`src/tester/services.ts`) talks to it. No Claude toolbelt
  (query, worker, or tester) has any docker-facing tool, and the built-in worker/tester
  bash guard denies Bash commands naming `clack-svc-launcher`, the `:2375` port, or the
  docker socket (best effort, not a boundary).
- The credentials directory is never mounted into the launcher.

**Residual risk — read this before enabling.** Agent code runs inside the same container
(same networks, same UID) as core code, so an agent that evades the bash guard (e.g. via
an interpreter it is allowed to run) can reach the launcher. What it can do there is
bounded by the launcher's own checks: start, stop or remove `clack-svc-*` containers of
allowlisted images within the memory budget, with no host mounts, privileges or ports.
Enabling this feature extends the trust you already place in worker-mode agents to
"can run allowlisted service containers".

## Memory math (deploy)

When the tester is enabled, the clack container's cap becomes
`total − 384 (host) − 896 (playwright) − 96 (launcher) − servicesBudgetMb`. On an
e2-standard-2 with a 512 MB budget that is ~6.0 GB — mind bundler spikes inside the
clack container; keep repo instructions sequencing heavy builds before service-backed
app boots. Changing `servicesBudgetMb` requires a redeploy (`gce-deploy.sh`) so
the reserve tracks the budget.

**Rollout ordering**: the new config keys are rejected by older builds (fail-fast
unknown-key check), so deploy the image BEFORE pushing a `config.json` that contains
them.

## Local dev

`docker-compose.tester.yml` includes a `clack-svc-launcher` service, built from the
repo's Dockerfile, run as root for the local docker socket, and mapped to
`127.0.0.1:2375` so a host-run `npm run dev` Clack can reach it — set
`tester.dockerProxyUrl` to `http://localhost:2375` locally.
