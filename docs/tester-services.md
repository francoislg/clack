# Per-repo tester services

Tester runs ("test this PR") execute inside the main Clack container, which has no
database and no Docker CLI. This feature lets a repository declare the service
containers its tester runs need (MySQL, Redis, …); Clack provisions them for the run
and tears them down when it ends, so full-stack PRs can be tested against a real
backend instead of a hand-mocked API surface.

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

## Config keys (`config.tester`)

| Key | Meaning |
|---|---|
| `dockerProxyUrl` | URL of the service launcher: `http://clack-svc-launcher:2375` on the VM, `http://localhost:2375` locally. Workspace-wide. Required only when a repo declares services. |
| `servicesBudgetMb` | Ceiling on Σ `memoryMb` per run. Runs declaring more abort before provisioning. The deploy scripts reserve this amount out of the clack container's memory cap and pass it to the launcher as `LAUNCHER_BUDGET_MB`, so budget, reserve and launcher limit always match. |
| `serviceImageAllowlist` | Exact-match list of images services may run (e.g. `["mysql:8", "redis:7"]`). The deploy passes it to the launcher as `LAUNCHER_IMAGE_ALLOWLIST`; the launcher enforces its own copy, so an image runs only once a deploy has carried it there. |

## Run lifecycle

1. Tester gate claims the run slot (serializes runs — services never race).
2. `tester_services.json` is loaded; guards run (allowlist, budget, launcher configured).
3. Provisioning (all-or-nothing): stale `clack-svc-<repo>-*` containers removed → image
   pulled if missing → container created (memory caps, tmpfs, `clack-svc` network) → started
   → TCP-probed until ready (60 s per service). Any failure tears down everything
   provisioned and aborts the run with a clear thread error; nothing was acquired yet.
   The workspace owner is also DMed (`tester.services_owner_alert`, best-effort) — the
   requester may not be the operator, so an infra failure (e.g. a service OOM-killed for
   an under-provisioned `memoryMb`) shouldn't go unnoticed.
4. The tester prompt gains a TEST SERVICES section (name, host, port, image) and the
   repo's `test_instructions.md` tells the tester how to wire the app (env overrides,
   migrations, seeds — seeding stays repo-side).
5. Teardown runs in the same `finally` as the slot release, on every exit path
   (success, failure, timeout, cancellation). Teardown errors are logged, never thrown.
   A graceful shutdown waits for this teardown before exiting.
6. At boot, before Slack connects, every configured repo's `clack-svc-<repo>-*` containers
   are removed (`removeOrphanedServices`, best effort, bounded to 10 s): no tester run is
   live at boot, so any such container is left over from a killed process. The launcher's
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
- Every create is validated against the request body: name `clack-svc-<repo>-<name>`,
  image in the launcher's own allowlist, `Memory` and `MemorySwap` set, equal, and within
  its own budget alongside the existing service containers, network `clack-svc`,
  `SecurityOpt` exactly `["no-new-privileges"]`. Only `Image`, `Env`, `Cmd` and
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
