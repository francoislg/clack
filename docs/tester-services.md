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
`slotIsolation: "mysql" | "redis" | "typesense"`:

```json
{
  "services": [
    {
      "name": "mysql",
      "image": "mysql:8",
      "memoryMb": 1024,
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
  and accepts TCP. Otherwise a run recreates it only when no other tester run is active
  and no baseline build is in flight, and a baseline build only when no run of any repo
  is active; otherwise a settings mismatch reuses the container with a warning, and a
  stopped or unreachable container fails the run. Before removing a container, Clack
  inspects it and logs its exit state, with a warning when the kernel OOM-killed it.
- **Memory**: a `tmpfs` mount counts toward the container's `memoryMb` cap, so a MySQL
  holding its data in tmpfs needs room for the buffer pool, the server and every
  database it stores (each repo's baseline plus the slot databases).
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
- **Typesense isolation** (`slotIsolation: "typesense"`): one container for every slot;
  at run start Clack deletes the collections prefixed `s<N>_`. The API key comes from
  `env.TYPESENSE_API_KEY` or an `--api-key` arg; without one the run fails.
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

## Data baseline

A repo whose test data is slow to build can declare a `baseline` in its
`tester_services.json`. Clack builds the data once per process into a baseline database,
and each run then decides how much of it to reuse. The repo owns the commands; core
chooses the mode and runs them. A baseline requires a reference to a mysql-isolated
shared service.

```json
{
  "services": [{ "name": "db", "shared": "mysql" }, { "name": "search", "shared": "typesense" }],
  "baseline": {
    "prepare": ["npm ci"],
    "build": "./scripts/test-data.sh --mode isolated",
    "check": "./scripts/test-data.sh --mode check",
    "clone": "./scripts/test-data.sh --mode clone",
    "isolatedPaths": ["packages/search/**"],
    "clonePaths": ["packages/db/migrations/**"],
    "resetAfterIdleMinutes": 30,
    "ports": { "APP_PORT": 3000 },
    "prefixEnv": "SEARCH_COLLECTION_PREFIX"
  }
}
```

| Key | Meaning |
|---|---|
| `prepare` | Commands run before every other command (dependencies, codegen). |
| `build` | Builds the data from scratch into the database in `MYSQL_DATABASE`. |
| `check` | Run before a shared run: exit 0 means the baseline fits the branch, 1 means it needs the branch's migrations, 2 means the command rejected its invocation. |
| `clone` | Brings a copy of the baseline up to the branch (its migrations). Without it, a run that needs a clone is isolated. |
| `isolatedPaths` / `clonePaths` | Globs over the branch's changed files (`origin/<default>...HEAD`) that force that mode. |
| `resetAfterIdleMinutes` | Delay after the repo's last run before a dirtied baseline is rebuilt (default 30). |
| `env`, `modeEnv.<mode>` | Extra app env, for every mode and per mode. |
| `ports` | App ports, offset by `(slot - 1) * 10` so concurrent runs don't collide. |
| `prefixEnv` | Env var receiving the search collection prefix; requires a typesense-isolated shared service. |

- **Modes** (`shared < clone < isolated`, the highest that applies wins): `isolated` when
  the requester asked for it (`run_test` `isolated`), the baseline isn't ready, the
  changed files can't be listed or one matches `isolatedPaths`; `clone` when one matches
  `clonePaths`; otherwise `shared`, then `check` may raise it (exit 1 → clone, 2 →
  isolated plus an owner DM).
- **Databases**: the baseline lives in `tester_base_<repo>`. Shared runs use it directly
  (the slot user gets DML on it, and the baseline is marked dirty); clone runs copy it
  into the slot database `tester_s<N>` then run `clone`; isolated runs recreate
  `tester_s<N>` and run `build`. Search collections use prefix `base` for shared and
  clone runs, `s<N>` for isolated ones.
- **Commands** run in the run's worktree (the baseline build runs in a detached checkout
  at `data/tester-baselines/<repo>`) with an allowlisted env plus the app env:
  `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE`, `BASELINE_MYSQL_DATABASE`, the Typesense and
  Redis hosts, and the prefix. Output is redacted and appended to the execution log;
  lines of `.worktree/results.tsv` are logged too. Timeouts: prepare and clone 300 s,
  check 120 s, build 900 s.
- **Lifecycle**: every baseline build (boot, soft restart, idle reset, invalidation) goes
  through one process-wide queue, so builds run one at a time and a repo is queued at
  most once. Every configured baseline builds in the background at boot; runs are
  isolated until it is ready. A soft restart rebuilds an idle repo's baseline only when
  it is not ready, is dirty, or was built from another commit (the main clone's fetched
  default branch) or another config (the `baseline` declaration and the settings of the
  shared services it uses); a repo with active runs is marked dirty, so the idle reset
  rebuilds it. When a shared MySQL or Typesense container this process started is
  replaced, every ready baseline is marked failed and dirty, and each idle repo's
  rebuild is queued. A failed build DMs the owner. When a declared command failed
  (`tester.baseline_build_failed`), the DM names the step (the first `FAIL` row of
  `.worktree/results.tsv`) and a redacted excerpt from the log that row's note names, else
  from the command output; it says isolated runs fail at that step too, since they run the
  same commands. Any other failure (`tester.baseline_setup_failed`) says runs use isolated
  data.
  When a repo's last run ends, a dirtied baseline is rebuilt after `resetAfterIdleMinutes`,
  unless a run starts first. A failed data step aborts the run and DMs the owner
  (`tester.data_step_failed`).
- **Prompt**: the TEST DATA section tells the tester the chosen mode and the env to export.

## Config keys (`config.tester`)

| Key | Meaning |
|---|---|
| `dockerProxyUrl` | URL of the service launcher: `http://clack-svc-launcher:2375` on the VM, `http://localhost:2375` locally. Workspace-wide. Required only when a repo declares services. |
| `servicesBudgetMb` | Ceiling on Σ `memoryMb` of a run's run services plus every shared service. Runs declaring more abort before provisioning. The deploy scripts reserve this amount out of the clack container's memory cap and pass it to the launcher as `LAUNCHER_BUDGET_MB`, so budget, reserve and launcher limit always match. |
| `serviceImageAllowlist` | Exact-match list of images services may run (e.g. `["mysql:8", "redis:7"]`). The deploy passes it to the launcher as `LAUNCHER_IMAGE_ALLOWLIST`; the launcher enforces its own copy, so an image runs only once a deploy has carried it there. |
| `serviceAccess` | `"network"` or `"loopback"`: how runs reach repo services (see [repo-services.md](repo-services.md)). Unset, detected from `/.dockerenv`. |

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
5. With a `baseline`, once the workspace is acquired, the data step picks the mode and
   prepares the slot's data (see "Data baseline"); a failure aborts the run.
6. The tester prompt gains a TEST SERVICES section (name, host, port, image, slot
   credentials) and the repo's `test_instructions.md` tells the tester how to wire the
   app (env overrides, migrations, seeds — seeding stays repo-side).
7. Teardown of the run services runs in the same `finally` as the slot release, on every
   exit path (success, failure, timeout, cancellation); shared containers keep running.
   Teardown errors are logged, never thrown. A graceful shutdown waits for this teardown
   before exiting.
8. At boot, before Slack connects, every `clack-svc-shared-*` container and every
   configured repo's `clack-svc-<repo>-*` containers, except repo-service containers,
   are removed (`removeOrphanedServices`, best effort, bounded to 10 s): no tester run is live at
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
- The one exception is a repo-service create (named `clack-svc-repo-*` and labelled
  `clack.repo-service=true`, see [repo-services.md](repo-services.md)): it may set
  restart policy `unless-stopped` and, only when the launcher's own
  `LAUNCHER_ALLOW_LOOPBACK_PUBLISH` is on, exactly one port binding of its exposed port
  to `127.0.0.1`. The VM deploy never turns it on.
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
allowlisted images within the memory budget, with no host mounts or privileges, and no
published ports beyond a repo service's single loopback port where the launcher allows it.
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

`docker-compose.services.yml` runs the `clack-svc-launcher` service, built from the
repo's Dockerfile, run as root for the local docker socket, and mapped to
`127.0.0.1:2375` so a host-run `npm run dev` Clack can reach it — set
`tester.dockerProxyUrl` to `http://localhost:2375` locally. It reads
`LAUNCHER_IMAGE_ALLOWLIST` and `LAUNCHER_BUDGET_MB` from the gitignored
`data/launcher.env` (template: `data/launcher.env.example`), creates the `clack-svc`
network, and sets `LAUNCHER_ALLOW_LOOPBACK_PUBLISH=true` so repo services can
publish on `127.0.0.1` (see [repo-services.md](repo-services.md)). Start it with
`docker compose -f docker-compose.services.yml up -d --build`.
