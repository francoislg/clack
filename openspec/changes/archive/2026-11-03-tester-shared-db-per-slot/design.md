# Design

## Context

- `src/changes/workflow.ts` claims the tester slot (`tryAcquireTesterSlot`, an in-memory map capped by `tester.maxConcurrent`). It then calls `provisionTesterServices` → `ensureServices` (`src/tester/services.ts`) and runs the tester. Its `finally` calls `stopTesterServices`, then releases the slot.
- `ensureServices` always removes `clack-svc-<repo>-*` and creates the containers again. The slot cap of 1 is what serializes runs over those containers.
- Clack talks to docker only through the service launcher (`src/serviceLauncher/`).
  - It allows container and image endpoints and denies exec, so Clack cannot run `mysql` or `redis-cli` inside a container.
  - It validates names against `^clack-svc-[a-zA-Z0-9][a-zA-Z0-9_.-]*$`.
  - Its create body is a strict schema (`Image`, `Env`, `Cmd`, `HostConfig`).
  - It enforces its own memory budget over every `clack-svc-*` container.
- Clack reaches services by container name on the service network, and already TCP-probes them.
- The monorepo's `tester_services.json` declares `mysql:8` (768 MB, tmpfs datadir, `MYSQL_ROOT_PASSWORD=root`, `MYSQL_DATABASE=<db>`) and `redis:7` (64 MB).
- The tester Claude seeds data itself per `tester_data_setup_instructions.md` (`database-init.ts --yes`, then `knex migrate:latest`), currently as root.

## Goals / Non-Goals

**Goals:**
- Two service kinds side by side: run services (current behavior, unchanged files keep working) and shared services.
- One shared service can serve several repos.
- Warm runs on shared services only reset their slot's data.
- `tester.maxConcurrent > 1` works for repos on shared services, each run isolated in its own database and its own Redis instance.
- The tester never gets the MySQL root password.

**Non-Goals:**
- A seeded template database copied into slots. Seeding stays per run (about 20 s plus migrations, and branch migrations must run anyway). A template is a later change, if seeding cost shows up in the run timings.
- Persisting shared data across process restarts (the datadir stays on tmpfs).
- Moving shared services into `data/sidecars.json` (see Decisions).

## Decisions

### Shared services are declared once, workspace-wide; repos reference them

- `data/configuration/tester_shared_services.json` is resolved through the same two-tier chain as other instruction files. It holds `services: [...]`: the run-service fields plus `slotIsolation`.
- A repo entry `{ "name": "db", "shared": "mysql" }` makes the shared `mysql` available to that repo's runs under the entry name.
- Why a central file instead of `lifetime: "shared"` on a repo entry: two repos sharing one container would otherwise each carry a copy of its settings, which can disagree. One declaration has one fingerprint. Sharing with a single repo is a reference from just that repo.
- The container is named `clack-svc-shared-<name>`. A plain hyphenated name stays a valid DNS label on the service network; a `.` would make Docker's embedded DNS see a domain (unverified, so avoided). The repo name `shared` is reserved: the repo config rejects it, so `clack-svc-<repo>-*` never overlaps the shared namespace.
- Alternative rejected: shared services in `data/sidecars.json`. Sidecars are operator infrastructure applied by `gce-deploy.sh`, outside the allowlist and budget guards. Shared services stay on the guarded launcher path.

### Lifetime of shared containers is per process

- The boot sweep removes `clack-svc-shared-*` as well as each repo's `clack-svc-<repo>-*`.
- A background warm-up then ensures every declared shared service.
- Run start calls the same ensure for the shared services it references, so a run works when warm-up failed or has not finished.
- Why per process: the root password lives only in memory, generated when the container is created. Removing the containers at boot means Clack never meets a MySQL whose root password it does not know. Persisting the password, or reading it back through container inspect, would keep a credential somewhere it doesn't need to be.

### Ensure = reuse when healthy and current

- A shared container is created with label `clack.settings=<sha256 of the canonical JSON of its declared spec>`. The launcher's `createBodyZod` gains `Labels: z.record(z.string(), z.string()).optional()`.
- Ensure lists the container (`/containers/json?all=1&filters=...`, which returns `Labels` and `State`). It reuses the container when it is running, the label matches, and a TCP probe succeeds.
- A missing container is created.
- When the container is stopped or unreachable, or its label differs, Clack recreates it only if the caller is the only active tester run. Otherwise a mismatch reuses the container with a warning, and stopped/unreachable fails the run.
- Ensures of the same shared service are serialized by an in-module promise chain keyed by the container name.
- On failure, a run removes only the shared container whose creation failed, inside that container's lock, plus its own run services. Shared containers it ensured before the failure stay, since another run may already use them.

### Run services keep today's lifecycle

- A run service is created fresh per run and removed in the workflow `finally`.
- `stopServices(repo)` lists only `clack-svc-<repo>-*`, which never matches shared names, so the existing teardown already leaves shared containers alone.
- Because run-service names are per repo, `tryAcquireTesterSlot` refuses a second active run for a repo that declares any run service.

### Slot numbers

- The `activeRuns` map stores `slot`. `tryAcquireTesterSlot({ sessionId, repo, branch, exclusiveRepo })` returns the lowest free slot in `1..cap`, or `null` when every slot is held, or when `exclusiveRepo` is set and another run for that repo is active.
- The workflow computes `exclusiveRepo` from the loaded declaration (any run service) before claiming. So the declaration is loaded before the slot claim. It is a cheap file read, and an invalid file already aborts before acquisition.

### MySQL slot isolation over a client connection

- Clack connects as root with `mysql2/promise` to `clack-svc-shared-<name>:<port>` and runs:
  `DROP DATABASE IF EXISTS tester_sN; CREATE DATABASE tester_sN; CREATE USER IF NOT EXISTS 'tester_sN'@'%' IDENTIFIED BY ?; ALTER USER 'tester_sN'@'%' IDENTIFIED BY ?; REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'tester_sN'@'%'; GRANT ALL PRIVILEGES ON tester_sN.* TO 'tester_sN'@'%';`
- Identifiers come only from the integer slot. Passwords are bound parameters.
- Slots are global across repos, so two repos sharing one MySQL never share a slot database.
- The root password comes from `crypto.randomBytes`. It is set through `MYSQL_ROOT_PASSWORD` at create time and kept in a module map keyed by container name.
- TCP accept happens before MySQL finishes init, so reset retries connect/auth with backoff, up to 60 s.
- Why a client library: exec is denied by the control plane, and allowing it would let launcher requests run arbitrary commands. A small dependency is the safer cost.

### Redis slot isolation

- A redis-isolated shared service runs as one container per slot, `clack-svc-shared-<name>-s<N>` for N in `1..maxConcurrent`, each with the same settings fingerprint and the same lifecycle (warm-up, ensure, recreate only while no other run is active).
- At run start Clack connects with the `redis` client and runs `FLUSHALL` on the slot's container.
- The tester points the app's Redis host at the slot container. No app support is needed.
- Why not db indexes or key prefixes: the monorepo has no db-index setting. `REDIS_PREFIX` is honoured by the API cache, BullMQ and the API socket.io adapter, but not by the auth server (OIDC, lockout and SSO keys), the websockets project or the emitter. Two slots on one Redis would share sessions and lockouts. A 64 MB container per slot is cheaper than patching every consumer.

### Prompt

`buildTestServicesSection` lists each service under its repo entry name:
- Run services: "fresh, torn down when the run ends".
- Shared services: "shared with other runs; your slot's data was reset for this run", plus the MySQL database, user and password or the slot's Redis host.

`StartedService` gains `kind: "run" | "shared"` and an optional `slot` with the credentials, never the root password.

### Budget

`tester.servicesBudgetMb` checks the run's run-service memory plus every declared shared service's memory (a redis-isolated one counts `maxConcurrent` times), because shared services are resident all the time. The launcher's own budget stays the hard limit on what is actually running.

## Risks / Trade-offs

- **Noisy neighbours**: concurrent runs, possibly from different repos, share MySQL CPU, IO and the buffer pool. → `maxConcurrent` stays 1 by default. Operators raise the shared MySQL `memoryMb` and `innodb-buffer-pool-size` with it.
- **A crash hits every slot**: an OOM-killed shared MySQL fails every active run's queries. → The next run start recreates it once no run is active.
- **Resident memory**: about 830 MB stays allocated while idle, and counts against the launcher budget. → Accepted. An operator who doesn't want it removes the shared declaration and declares run services instead.
- **Redis isn't authenticated**: a tester could connect to another slot's Redis container. → Accepted (synthetic data, a shared network already).
- **Fingerprint mismatch while busy** keeps the old settings until an idle start. → Logged.
- **The launcher must be redeployed** for `Labels`. Until then, shared creates are refused with a clear launcher error, and run services are unaffected.
- **A missing `MYSQL_NAME` falls back to the monorepo's default database name**, which doesn't exist on the shared server, so the run fails loudly rather than touching another slot. → The repo instructions set `MYSQL_NAME` explicitly.

## Monorepo fit

Confirmed with the monorepo session:
- Its apps read `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD` and `MYSQL_NAME` (not `MYSQL_DATABASE`). `MYSQL_READ_HOST` stays unset so reads use the same host.
- The seed guard allows a non-localhost host through `SEED_ALLOWED_DB_HOSTS=clack-svc-shared-mysql`.
- `database-init.ts` drops and creates only its own database, so ALL on `tester_sN.*` is enough. The knex migrations need `CLAUDE_DESKTOP_MCP_CLIENT_SECRET` and `MCP_INTROSPECTION_CLIENT_SECRET` set to any value.
- After seeding, `bin/ensure-hub-redirects.js` runs with the slot env before the auth server starts. It needs `NATIVE_AUTH_CLIENT_ID`, `HUB_SUPERADMIN_AUTH_CLIENT_ID`, `NEWSFEED_SERVER_URL` and `SUPER_ADMIN_CLIENT_URL`, taken from `.env.example`.
- A future template dump would use `mysqldump --no-tablespaces --set-gtid-purged=OFF`, which works as the slot user.
