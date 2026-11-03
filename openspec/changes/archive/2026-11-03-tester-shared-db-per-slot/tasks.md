# Tasks

## 1. Declarations

- [x] 1.1 `src/tester/servicesConfig.ts`: a repo entry is a run service (today's fields) or a reference `{ name, shared }` (a zod union). Tests in `servicesConfig.test.ts`: both entry kinds parse, a mixed entry is rejected, a duplicate name is rejected, existing files parse unchanged.
- [x] 1.2 Same module: `loadSharedTesterServices()` reads `tester_shared_services.json` through `resolveInstructionFile` (fail loudly, like the repo loader). Entries are the run-service fields plus `slotIsolation: z.enum(["mysql", "redis"]).optional()`. A `superRefine` rejects `MYSQL_ROOT_PASSWORD` or `MYSQL_DATABASE` in a mysql-isolated service's env, and a duplicate isolation kind. A resolver joins a repo declaration with the shared file and fails on an unknown reference. Tests for each rejection, an absent shared file, and an unknown reference.
- [x] 1.3 Reserve the repo name `shared` in the repository config validation (fail-fast boot error). Test in the config schema tests.

## 2. Slots

- [x] 2.1 `src/tester/concurrency.ts`: `ActiveTesterRun` gains `slot: number`. `tryAcquireTesterSlot({ sessionId, repo, branch, exclusiveRepo })` returns the lowest free slot in `1..cap`, or `null` at the cap, or `null` when `exclusiveRepo` is set and another run for that repo is active. Update the Home Tab Workers section to show the slot. Tests in `concurrency.test.ts`: lowest free slot, reuse after release, `null` at the cap, exclusive repo refused while another repo's run is accepted.
- [x] 2.2 `src/changes/workflow.ts`: load and resolve the declarations before claiming the slot. Pass `exclusiveRepo` = "declares any run service". An invalid declaration aborts before the claim. Tests in `workflow.test.ts`.

## 3. Launcher

- [x] 3.1 `src/serviceLauncher/validation.ts`: `createBodyZod` accepts `Labels: z.record(z.string(), z.string()).optional()`. Tests in `validation.test.ts` (accepted with labels; other unknown keys still refused).

## 4. Shared lifecycle

- [x] 4.1 `src/tester/sharedServices.ts`: `sharedContainerName(name, slot?)` = `clack-svc-shared-<name>`, or `clack-svc-shared-<name>-s<N>` for a redis-isolated service (one container per slot `1..maxConcurrent`, each ensured like any shared container). Add a settings fingerprint (sha256 of canonical JSON) set as label `clack.settings`. `containerListSchema` parses optional `Labels` and `State`. Tests for fingerprint stability (key order) and change detection.
- [x] 4.2 `ensureSharedServices({ instances, declared, tester, canRecreate })` (new `src/tester/sharedServices.ts`):
  - reuse a running container that matches the label and passes the TCP probe;
  - create a missing one;
  - recreate a stopped, unreachable or mismatched one only when `canRecreate()` (no other active run);
  - otherwise reuse on mismatch with a warning, or fail on stopped/unreachable;
  - serialize per container name with an in-module promise chain;
  - on failure, remove only the container whose creation failed (inside its own lock); containers already ensured stay;
  - for mysql isolation, generate the root password, inject `MYSQL_ROOT_PASSWORD`, and keep it in a module map.
  
  Apply the allowlist and budget guards (run services plus all shared services, a redis-isolated one counted `maxConcurrent` times). Unit tests with the `ServiceLifecycleDeps` fakes: warm reuse (no create/remove), cold create, mismatch idle vs busy, stopped while busy fails, partial failure removes only new containers, two concurrent ensures create once.
- [x] 4.3 Keep run services on today's `ensureServices`/`stopServices` path (repo prefix only). Add a test that `stopServices` never touches a `clack-svc-shared-*` container.
- [x] 4.4 Boot: `removeOrphanedServices` also removes `clack-svc-shared-*`. Then, when the tester is enabled and `dockerProxyUrl` is set, warm up every declared shared service in the background; log a failure and never block boot. Tests: shared containers swept, warm-up after the sweep, failure logged, boot not awaiting it.

## 5. Slot isolation

- [x] 5.1 Add the `mysql2` and `redis` dependencies (use `npx npm@latest install`; see the dependency-bump memory).
- [x] 5.2 New `src/tester/slotIsolation.ts`, with injectable client factories:
  - `resetMysqlSlot(host, port, rootPassword, slot)` runs the drop/create/user/revoke/grant sequence from design.md with a bound password, retrying connect/auth with backoff up to 60 s, and returns `{ database, user, password }`;
  - `resetRedisSlot(host, port)` runs `FLUSHALL` on the slot's container (`clack-svc-shared-<name>-s<N>`).
  
  Unit tests in `slotIsolation.test.ts` mock the factories: exact statements and parameters, identifiers only from the integer slot, retry then success, retry exhausted → typed error, fresh password per call.
- [x] 5.3 `provisionTesterServices` (`src/changes/workflow.ts`): ensure the referenced shared services, provision the run services, reset every isolated shared service for the slot, and build `StartedService` (`kind`, optional `slot`) under the repo entry names. On failure, remove the run services and keep the shared containers (owner DM as today). The `finally` still tears down run services only. Tests in `workflow.test.ts` with the lifecycle and reset mocked.
- [x] 5.4 `src/changes/workflow.ts`: tie `WorkflowDeps` to the new functions. The `finally` calls `stopTesterServices` only when run services were started; slot release stays unconditional. Tests: shared-only run never calls teardown; mixed run tears down run services.

## 6. Prompt

- [x] 6.1 `src/tester/prompt.ts` `buildTestServicesSection`: per service, "fresh, torn down when the run ends" (run) or "shared with other runs; your slot's data was reset for this run" plus the MySQL database, user and password, or the slot's Redis host (shared). Tests in `prompt.test.ts`: slot fields present, root password absent, a run-only repo's output unchanged.

## 7. Integration

- [x] 7.1 `src/tester/slotIsolation.integration.test.ts`: against a real MySQL and Redis when `CLACK_IT_MYSQL_URL` / `CLACK_IT_REDIS_URL` are set (skipped otherwise). Slot 2's user cannot read or drop `tester_s1`; reset empties the slot database; the old password stops working after a reset; a Redis reset empties that instance. Redis slots are separate containers, so cross-slot isolation needs no integration test.

## 8. Config and docs

- [x] 8.1 `docs/changes-workflow.md` (tester services): run vs shared services, the shared file and references, per-process lifetime and warm-up, slot isolation, the fingerprint, `maxConcurrent` and the per-repo rule, the launcher redeploy for `Labels`.
- [x] 8.2 Local config:
  - a new `data/configuration/tester_shared_services.json` with the monorepo's `mysql` (`slotIsolation: "mysql"`, no `MYSQL_ROOT_PASSWORD` or `MYSQL_DATABASE`) and `redis` (`slotIsolation: "redis"`);
  - the monorepo's `tester_services.json` becomes references;
  - its `tester_data_setup_instructions.md` and `test_instructions.md` take the database, user, password and Redis host from TEST SERVICES and set the env from design.md "Monorepo fit": `MYSQL_HOST`/`PORT`/`USER`/`PASSWORD`/`NAME` (no `MYSQL_READ_HOST`), `SEED_ALLOWED_DB_HOSTS=clack-svc-shared-mysql`, the two migration secrets, and `bin/ensure-hub-redirects.js` before the auth server starts.
  
  These are VM-side files: push them with the deploy (and the launcher redeploy) only on the user's go, after a hash check.

## 9. Clips

- [x] 9.1 `src/tools/worker/recordAndUpload.ts`: replace mpdecimate with a `freezedetect` pass (stretches of 4 s or more) and a `select` filter that keeps the first second of each and cuts the rest. Unit tests for the parser and the filter; the sidecar pipeline integration test runs both passes.

## 10. Verify

- [x] 10.1 `npm run check`.
- [ ] 10.2 Live: with `tester.maxConcurrent: 2`, start two monorepo tester runs on different PRs. Both seed and drive their apps on slots 1 and 2, and the second start creates no container.
- [x] 10.3 `openspec validate tester-shared-db-per-slot --strict`.
