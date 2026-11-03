# Proposal

## Why

Every tester run creates its own MySQL and Redis containers, waits for them to accept connections, and destroys them at the end. That costs boot time on every run and ties the services to one run at a time: two runs would fight over the same `clack-svc-<repo>-<name>` containers, so `tester.maxConcurrent` cannot usefully go above 1. Some setups (the monorepo's MySQL and Redis) are better served by long-lived services that every slot, and every repo that wants them, share, with each slot isolated in its own database. Other services are fine per run, so both ways must coexist.

## What Changes

- New workspace-wide shared service declaration, `data/configuration/tester_shared_services.json` (two-tier):
  - Each shared service runs as one long-lived container `clack-svc-shared-<name>`, used by every repo that references it.
  - Shared containers start in the background at boot, are re-created at run start when missing, stopped, unreachable or out of date (only while no other run is active), and are never torn down by a run. The boot sweep still removes them, so each process starts fresh.
- A repo's `tester_services.json` entry is either:
  - a **run service**, today's behavior: created per run, torn down at run end; or
  - a **reference** `{ "name": "...", "shared": "<shared service>" }`.
  
  Existing files keep working unchanged.
- Each active tester run holds a numbered slot (`1..maxConcurrent`), the lowest one free, global across repos.
- A shared service can declare `slotIsolation`:
  - `"mysql"`: Clack generates and keeps the root password. At run start it drops and re-creates the slot's database `tester_s<N>`, and gives that slot a MySQL user with a fresh random password, granted only on its own database.
  - `"redis"`: Clack runs one small container per slot (`clack-svc-shared-<name>-s<N>`) and flushes it at the start of the slot's run. Apps need no db-index or key-prefix support: the monorepo has no db-index setting, and its auth server and websockets ignore `REDIS_PREFIX`.
- The tester gets only its slot's credentials, never root. A mysql-isolated shared service must not declare `MYSQL_ROOT_PASSWORD` or `MYSQL_DATABASE`.
- A repo with any run service still allows only one run for that repo at a time (its container names are per repo). A repo that only references shared services runs up to the slot cap.
- The TEST SERVICES prompt section adds the slot credentials, and says per service whether it is fresh for the run or shared with its slot data reset.
- The tester concurrency requirement now matches the code: requests beyond the cap are rejected with the busy message.
- The service launcher accepts a `Labels` map on container create, for the shared-service settings fingerprint.
- New runtime dependencies: `mysql2` and `redis`. Clack uses them to provision slots, because docker exec is denied by the control plane.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tester-services`: adds the shared declaration file, reference entries, shared lifetime and boot warm-up, the settings fingerprint, per-slot MySQL and Redis isolation, and the per-repo concurrency rule for run services. Guard rails, teardown and the prompt cover both kinds.
- `tester-mode`: the concurrency cap rejects requests beyond the cap and assigns each run a slot number.

## Impact

- Code:
  - `src/tester/servicesConfig.ts`: reference entries, plus a loader for the shared file.
  - `src/tester/services.ts`: shared ensure, fingerprint and root password; teardown limited to run services.
  - New `src/tester/slotIsolation.ts`.
  - `src/tester/concurrency.ts`: slots and the per-repo rule.
  - `src/changes/workflow.ts`, `src/tester/prompt.ts`.
  - Boot sweep and warm-up.
  - `src/serviceLauncher/validation.ts`: `Labels`.
- Dependencies: `mysql2`, `redis`.
- Service launcher image: it needs a rebuild and redeploy for `Labels`.
- Config (VM-side, pushed with the deploy on the user's go):
  - new `data/configuration/tester_shared_services.json` with the monorepo's MySQL and Redis;
  - the monorepo's `tester_services.json` becomes references;
  - its test and data-setup instructions read the slot credentials from TEST SERVICES.
- Memory: shared services stay resident (about 830 MB for MySQL and Redis) and count against the launcher's memory budget all the time.
- Monorepo fit (confirmed with the monorepo session): the seed guard accepts the shared host through `SEED_ALLOWED_DB_HOSTS`, and `database-init.ts`, the knex migrations and the persona seed run as a user with ALL on one database.
- Docs: `docs/changes-workflow.md` (tester services).
