# Repo services

## What they are

Repo services are long-lived service containers (database, queue, search, …) that a
repository declares once. Clack runs one container per service per repository, shared by
every worker and tester run of that repository; the data survives runs and Clack
restarts. Keeping each workspace's data apart is the repository's job, keyed by
`CLACK_SERVICE_SLOT`.

Tester services (`tester_services.json`, see [tester-services.md](tester-services.md))
are separate: fresh per run or per process, and reachable from tester runs only.

## Declaring them

`data/configuration/<repo>/services.json` (two-tier resolution — a
`default_configuration` copy works too):

```json
{
  "services": [
    {
      "name": "db",
      "image": "mongo:8",
      "memoryMb": 512,
      "port": 27017,
      "runEnv": { "ACME_DB_URL": "mongodb://{host}:{port}" }
    },
    {
      "name": "search",
      "image": "typesense/typesense:30.1",
      "memoryMb": 256,
      "port": 8108,
      "env": { "TYPESENSE_API_KEY": "local-test-key", "TYPESENSE_DATA_DIR": "/data" },
      "tmpfs": ["/data"],
      "runEnv": { "ACME_SEARCH_HOST": "http://{host}:{port}", "ACME_SEARCH_KEY": "local-test-key" }
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `name` | Lowercase letters, digits and hyphens; unique within the file. |
| `image` | Must appear in `tester.serviceImageAllowlist` and in the launcher's own allowlist. |
| `memoryMb` | Hard memory cap on the container. |
| `port` | The container port the runs connect to; also the readiness probe target. |
| `hostPort` | Optional fixed host port in loopback mode; Docker picks a free one otherwise. |
| `env` | Container environment. |
| `args` | Container command arguments. |
| `tmpfs` | Absolute container paths mounted as tmpfs (in-memory, wiped on stop). |
| `runEnv` | Env var name → template handed to runs. Only `{host}` and `{port}` are substituted. `CLACK_SERVICE_SLOT` and the agent allowlist names (such as `PATH`) are reserved. |

`runEnv` values are shown in prompts and logs: never put a real secret there. An invalid
file makes every service of the repository unavailable, with the validation error as the
reason.

## Access modes

- **`network`**: runs reach a service by its container name on the `clack-svc` network.
  For Clack running in a container (e.g. the VM deploy).
- **`loopback`**: the service port is published on `127.0.0.1`. For Clack running on the
  host.

`tester.serviceAccess` sets the mode; unset, Clack picks `network` when `/.dockerenv`
exists and `loopback` otherwise. Loopback needs the launcher's
`LAUNCHER_ALLOW_LOOPBACK_PUBLISH=true`, which `docker-compose.tester.yml` sets and the VM
deploy never does.

## Lifecycle

- **Container**: `clack-svc-repo-<repo>-<name>`, labelled `clack.repo-service=true`,
  `clack.repo=<repo>` and with a fingerprint of its settings, restart policy
  `unless-stopped`. Cleanup acts only on containers whose `clack.repo` label names the
  repository exactly, so repositories with overlapping names (`app`, `app-web`) never
  touch each other's containers.
- **Ensure**: before each run's agent starts, Clack ensures the repository's services
  (one ensure per repository at a time). A container that is running, has matching
  settings and accepts TCP is reused; a stopped one is started; otherwise one is created
  (the image pulled if absent). A 60 s TCP readiness wait follows.
- **Changed settings** re-create the container, dropping its anonymous volumes and so
  its data, only when no other run of the repository is live; otherwise the old
  container is kept and a warning logged.
- **Undeclared services**: a container whose service is no longer declared is removed on
  the next ensure.
- **Cleanup**: the boot sweep and tester-service cleanup never touch repo services.
- **Data** lives in the image's anonymous volume (e.g. `mongo`'s `/data/db`) unless the
  service declares `tmpfs`.

## What runs get

- **Env vars** in every Bash command: each `runEnv` entry rendered with the service's
  endpoint, plus `CLACK_SERVICE_SLOT`, the workspace folder name (such as `worker-2`).
- **Prompt**: a SERVICES section in the worker and tester system prompts lists each
  service, its endpoint and its env var names.

## Failures

- A **tester run** aborts before acquiring a workspace when any repo service is
  unavailable, and the owner gets a DM.
- A **worker run** continues: its prompt names the unavailable service and the reason,
  and that service's env vars are not set.

## Limits

- Images must be in `tester.serviceImageAllowlist`.
- Repo services' memory must fit `tester.servicesBudgetMb`, and counts toward tester
  runs' budget alongside run and shared services.
- `tester.dockerProxyUrl` is required.
- Repo services work whether or not `tester.enabled` is on.

## Local setup

For a host-run Clack:

1. Start the launcher with `LAUNCHER_IMAGE_ALLOWLIST` (comma-separated) and
   `LAUNCHER_BUDGET_MB` in the environment:
   `docker compose -f docker-compose.tester.yml up -d clack-svc-launcher`.
2. Make sure the `clack-svc` network exists (`docker network ls`); create it with
   `docker network create clack-svc` if it is missing.
3. Set `tester.dockerProxyUrl` to `http://localhost:2375`, plus
   `tester.serviceImageAllowlist` and `tester.servicesBudgetMb`.
4. Write `data/configuration/<repo>/services.json`.

Code lives in `src/repoServices/`.
