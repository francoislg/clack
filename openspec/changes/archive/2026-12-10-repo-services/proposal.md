## Why

A repository whose app needs a database, a queue or a search engine can't be worked on or tested by Clack unless an operator starts those services by hand and keeps them running. Tester services exist, but they serve tester runs only, live on the `clack-svc` docker network (reachable only when Clack itself runs in a container), and start fresh per run. When Clack runs on the host, as in local installs, neither worker nor tester runs can reach them, and a tester run burns minutes acquiring a workspace before finding its services missing.

## What Changes

- A repository MAY declare **repo services** in `data/configuration/<repo>/services.json` (two-tier, zod-validated, fail-fast per run): image, memory, container port, optional fixed host port, container env, args, tmpfs, and the **run env** each service gives to runs, as templates over `{host}` and `{port}` (e.g. `ACME_DB_URL = "mongodb://{host}:{port}"`).
- Clack **manages** them: one long-lived container per declared service per repo (`clack-svc-repo-<repo>-<name>`, restart policy `unless-stopped`), created on the first worker or tester run of that repo that needs it, reused while its settings fingerprint matches and it accepts connections, recreated when its declaration changes and no run of that repo is live. They survive Clack restarts: the boot sweeps leave them alone.
- **Access mode** decides how runs reach them: `network` (by container name on `clack-svc`, when Clack runs in a container) or `loopback` (published on `127.0.0.1`, on a Docker-chosen host port unless the declaration fixes one, when Clack runs on the host). It defaults from where Clack runs and can be set in config.
- Before a worker or tester run of the repo starts its agent, Clack ensures the services are ready and passes their rendered run env, plus `CLACK_SERVICE_SLOT` (the run's workspace name), into the run's environment. Both the worker and the tester prompt get a SERVICES section listing each service, its endpoint and its env var names, and saying that keeping each workspace's data apart is the repository's job, keyed by `CLACK_SERVICE_SLOT`.
- A service that can't be made ready fails a tester run before workspace acquisition, with the reason and an owner DM. A worker run continues, with the SERVICES section naming the unavailable service and why.
- The **service launcher** accepts, for repo-service containers only, a restart policy of `unless-stopped`, and, only when its own deploy-time setting allows it, one port binding of the declared container port to `127.0.0.1`. The GCE deploy never enables loopback publishing.
- Repo services count toward `tester.servicesBudgetMb` and their images must be in `tester.serviceImageAllowlist`. The launcher settings serve both run kinds, and repo services work whether or not `tester.enabled` is on.
- Existing tester services (`tester_services.json`, `tester_shared_services.json`) are unchanged.

## Capabilities

### New Capabilities

- `repo-services`: per-repo managed service containers shared by worker and tester runs: declaration, lifecycle, access modes, run env and prompt injection, failure handling.

### Modified Capabilities

- `tester-service-launcher`: the create validation admits a repo-service container's `unless-stopped` restart policy and, when the launcher's own setting enables it, a single loopback port binding of the declared port.
- `tester-services`: the boot-time sweep and the run-start stale-container cleanup leave repo-service containers in place; the guards count repo services in the memory budget.

## Impact

- New: `src/repoServices/` (config loader, lifecycle, env and prompt rendering).
- Changed: `src/serviceLauncher/validation.ts` and `config.ts` (restart policy, loopback publish setting, `v` on remove), `src/tester/services.ts` (sweeps skip repo services), `src/changes/workflow.ts` (ensure before worker and tester runs), `src/changes/execution.ts` (run env), worker and tester prompt builders, `src/configSchemas.ts` (`tester.serviceAccess`).
- Deploy and local setup: `docker-compose.tester.yml` sets the launcher's loopback setting for local use; `scripts/gce-deploy.sh` leaves it off.
- Docs: `docs/tester-services.md` (launcher), a new `docs/repo-services.md`, `docs/changes-workflow.md`.
- No change for repositories without `services.json`.
