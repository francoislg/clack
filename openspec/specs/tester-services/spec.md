# tester-services Specification

## Purpose

Per-repo service containers for tester ("test this PR") runs: a repository declares the backing services its tests need (MySQL, Redis, …) in a `tester_services.json` file, and Clack provisions them for the run through a restricted docker-socket-proxy control plane — guarded by an image allowlist, a memory budget, and a container-name namespace — then tears them down when the run ends. Fully inert until both an operator configures the control plane and a repo declares services.
## Requirements
### Requirement: Per-repo service declaration file

A repository MAY declare service containers its tester runs need in `data/configuration/<repo>/tester_services.json` (or the `default_configuration` tier), resolved through the two-tier instruction chain. Each entry is either a run service (provisioned for the run) or a reference to a shared service. The file SHALL be validated with a zod schema.

#### Scenario: Schema fields

- **WHEN** `tester_services.json` is validated
- **THEN** `services` is an array whose entries each have a required `name` (`/^[a-z0-9-]+$/`, unique within the file)
- **AND** a run-service entry has required `image` (non-empty string), `memoryMb` (positive integer), and `port` (1–65535), and optional `env` (string→string map), `args` (string array), and `tmpfs` (string array of absolute container paths, each starting with `/`)
- **AND** a reference entry has only `name` and `shared` (the name of a service in the shared declaration file)

#### Scenario: Unknown shared reference

- **WHEN** a reference entry names a `shared` service that the shared declaration file does not declare
- **THEN** the run aborts before any workspace is acquired, naming the entry and the missing shared service

#### Scenario: File absent

- **WHEN** a tester run starts for a repo with no `tester_services.json` in either tier
- **THEN** no services are provisioned and the run proceeds without services

#### Scenario: Valid file

- **WHEN** a tester run starts for a repo whose `tester_services.json` parses and validates
- **THEN** its run services are provisioned, its referenced shared services are made ready, and the run's slot data is reset, before workspace acquisition

#### Scenario: Invalid file aborts the run

- **WHEN** `tester_services.json` exists but is malformed JSON or fails schema validation
- **THEN** the run aborts before any workspace is acquired, with an error naming the file and the validation failure
- **AND** the run is NOT silently executed without services

### Requirement: Docker control plane is the service launcher used by core code only

Service containers SHALL be managed through the Clack service launcher (see `tester-service-launcher`), reachable only via `tester.dockerProxyUrl` on a docker network shared by the launcher and the app container alone. No Claude-facing tool (query, worker, or tester toolbelt) SHALL expose docker operations; only core lifecycle code calls the launcher.

#### Scenario: Proxy network placement

- **WHEN** the launcher runs
- **THEN** it is on the `clack-ctl` network with the app container only, and is NOT port-mapped to the host
- **AND** `tester.dockerProxyUrl` is a single workspace-wide key — one launcher serves all repos

#### Scenario: Proxy required when services are declared

- **WHEN** a repo declares services but `tester.dockerProxyUrl` is not configured
- **THEN** the run aborts with a configuration error before acquisition

#### Scenario: Proxy unreachable

- **WHEN** the launcher does not respond at `tester.dockerProxyUrl`
- **THEN** the run aborts with an error naming the URL, before any workspace is acquired

#### Scenario: No docker capability for Claude

- **WHEN** the tester toolbelt is built for a run with services
- **THEN** it contains no docker-facing tool, and the injected prompt instructs the tester not to start its own containers

#### Scenario: Bash access to the control plane is denied

- **WHEN** a worker or tester Bash command references the launcher container name, the docker API port, or the docker socket
- **THEN** the built-in bash guard denies the command with a reason pointing at the provisioned TEST SERVICES

#### Scenario: Browser cannot reach the control plane

- **WHEN** a page loaded in the Playwright sidecar requests `http://clack-svc-launcher:2375/`
- **THEN** the name does not resolve and no request reaches the launcher

### Requirement: Guard rails bound what services can run

The system SHALL enforce three guards before provisioning: (1) every run and shared service `image` MUST appear in `tester.serviceImageAllowlist`; (2) the declared memory of the run's services, its shared services and the repository's repo services MUST NOT exceed `tester.servicesBudgetMb`; (3) lifecycle code SHALL only create, stop, or remove containers whose derived name starts with `clack-svc-`.

#### Scenario: Derived container names

- **WHEN** lifecycle code names a service container
- **THEN** the name is `clack-svc-<repo>-<name>` for a run service, `clack-svc-shared-<name>` for a shared service and `clack-svc-repo-<repo>-<name>` for a repo service, and no setting changes it

#### Scenario: Image not allowlisted

- **WHEN** a run or referenced shared service's image is absent from `tester.serviceImageAllowlist`
- **THEN** the run aborts naming the offending image, and nothing is pulled or created

#### Scenario: Budget exceeded

- **WHEN** the run's run-service memory plus the shared services' memory exceeds `tester.servicesBudgetMb`
- **THEN** the run aborts naming the declared total and the budget, and nothing is created

#### Scenario: Repo services count toward the budget

- **WHEN** a repo's repo services declare 512 MB, its run services 768 MB, and `tester.servicesBudgetMb` is 1024
- **THEN** a tester run of that repo aborts naming the declared total and the budget

#### Scenario: Foreign container untouched

- **WHEN** teardown runs on a VM that also hosts containers not named `clack-svc-*` (e.g. `clack`, `clack-playwright`)
- **THEN** those containers are never stopped or removed by service lifecycle code

### Requirement: Services are provisioned before acquisition and ready before the run starts

After the tester slot is claimed and before any worktree is acquired, the system SHALL make every run service and referenced shared service ready, then reset the run's slot data, all-or-nothing: on any failure the run SHALL abort with an error naming the service, remove its run services and any shared container it created in that attempt, and release the tester slot. A shared container the run reused SHALL NOT be removed.

#### Scenario: Readiness timeout

- **WHEN** a service created for this run never accepts TCP connections within the 60-second bounded wait
- **THEN** the run aborts with an error naming the service, the containers this run created are removed, and the tester slot is released

#### Scenario: Image pull failure

- **WHEN** pulling a declared image fails (network error, image not found)
- **THEN** the run aborts with an error naming the image, the containers this run created are removed, and the tester slot is released
- **AND** a partial service set never reaches the tester

#### Scenario: Slot reset failure

- **WHEN** the services are ready but resetting the slot's database or Redis instance fails
- **THEN** the run aborts with an error naming the service, shared containers stay up, run services are removed, and the tester slot is released

#### Scenario: Concurrent run rejected before provisioning

- **WHEN** a tester run is requested while every tester slot is held
- **THEN** it is rejected by the tester-slot gate before any service provisioning starts

### Requirement: Service provisioning steps

For a run service the system SHALL remove any existing `clack-svc-<repo>-<name>` container and create it fresh. For a shared service it SHALL reuse a running `clack-svc-shared-<name>` container whose settings fingerprint matches and that accepts TCP connections, and otherwise create it. Creation SHALL pull the image if absent, apply a hard memory cap (`memoryMb` as memory and memory-swap), tmpfs, env, args, `NetworkMode: "clack-svc"`, start it, and wait up to 60 seconds for TCP.

#### Scenario: Cold start

- **WHEN** a tester run starts for a repo declaring MySQL and Redis and no service containers exist
- **THEN** both containers are created on the `clack` network with their declared memory caps and are TCP-reachable before the worktree is acquired

#### Scenario: Stale container from a crashed prior run

- **WHEN** a run-service `clack-svc-<repo>-<name>` container already exists at provisioning time
- **THEN** it is removed and recreated fresh, so the run starts from a clean (empty) service state

#### Scenario: Warm shared start

- **WHEN** a tester run starts and every referenced shared container is running with the current settings and accepts TCP connections
- **THEN** no shared container is created, pulled, or removed, and the run proceeds to the slot reset

#### Scenario: Shared container stopped or unreachable

- **WHEN** a shared container exists but is not running or does not accept TCP connections
- **THEN** it is removed and recreated when no other tester run is active, and the run aborts naming the service otherwise

#### Scenario: Browser cannot reach services

- **WHEN** a page in the Playwright sidecar requests a service host, run or shared
- **THEN** the name does not resolve

### Requirement: Services are torn down on every run exit path

Run-service containers SHALL be stopped and removed in the same guaranteed-release site as the tester slot, covering normal completion, delivery-gate failure, execution errors, timeouts, and user cancellation. Shared service containers SHALL NOT be stopped or removed by any run exit path.

#### Scenario: Normal completion

- **WHEN** a tester run with services completes and delivers
- **THEN** every run-service container of the repo is stopped and removed, and shared containers keep running

#### Scenario: Timeout or crash mid-run

- **WHEN** the run times out or the execution throws after services were provisioned
- **THEN** the same teardown runs, no run-service container outlives the run, and shared containers keep running

#### Scenario: Partial teardown failure

- **WHEN** stopping or removing a run-service container fails (container already gone, proxy error)
- **THEN** teardown of the remaining containers proceeds, the errors are logged, and slot release is never blocked — any remnant is recovered by the next run's stale-container cleanup

### Requirement: Tester prompt advertises running services

When services were provisioned, the tester system prompt SHALL include a TEST SERVICES section listing each service's name, host, port and image, plus the slot credentials of each isolated shared service. It SHALL say that run services are fresh and torn down at run end, and that shared services are shared with other runs, with the slot's data reset for this run. With no services the section SHALL be absent. A repo with a baseline SHALL get the run's data mode and environment instead.

#### Scenario: Services running

- **WHEN** the prompt is assembled for a run whose services are ready
- **THEN** it contains one line per service with resolved host and port

#### Scenario: Isolated services show slot credentials

- **WHEN** the run holds slot N and the repo references a `mysql`-isolated and a `redis`-isolated shared service
- **THEN** the MySQL line names database `tester_s<N>`, the slot user, and its password, and the Redis line names the slot's host `clack-svc-shared-<name>-s<N>`
- **AND** the MySQL root password appears nowhere in the prompt

#### Scenario: No services

- **WHEN** the prompt is assembled for a repo with no declaration file
- **THEN** no TEST SERVICES section appears

#### Scenario: Baseline run

- **WHEN** the prompt is assembled for a `shared` run of a repo with a baseline
- **THEN** the section names mode `shared`, says the data is ready and that migrate, seed and ingest must not run, and lists the environment, including the baseline database name and the slot's ports

### Requirement: Deploy provisions the service launcher and reserves the services budget

`scripts/gce-deploy.sh` SHALL, when `tester.enabled` is true in the local config, ensure the service launcher (fixed memory cap, `clack-ctl` network, no host port, image allowlist and budget from the local config) runs alongside the Playwright sidecar, recreating it when missing or when the app image, its allowlist or its budget changed. The clack container's memory cap SHALL subtract the launcher reserve and `tester.servicesBudgetMb` in addition to the host and Playwright reserves.

#### Scenario: Tester enabled with a budget

- **WHEN** the deploy runs with `tester.enabled: true` and `tester.servicesBudgetMb: 512`
- **THEN** the launcher is running with its cap, and the clack container's cap equals total − host reserve − Playwright reserve − launcher reserve − 512

#### Scenario: Tester disabled

- **WHEN** the deploy runs with `tester.enabled: false` and a launcher is running
- **THEN** the launcher is removed

#### Scenario: Proxy already running

- **WHEN** the deploy runs with the tester enabled and the launcher is running from the current app image with the current allowlist and budget
- **THEN** it is left running

#### Scenario: App image changed

- **WHEN** the deploy ships a new app image
- **THEN** the launcher is recreated from it

#### Scenario: Allowlist changed

- **WHEN** the deploy runs after `tester.serviceImageAllowlist` changed
- **THEN** the launcher is recreated with the new allowlist

#### Scenario: Tester disabled

- **WHEN** the deploy runs with the tester disabled
- **THEN** any existing launcher, `clack-ctl` and `clack-svc` networks are removed and no launcher or budget reserve is subtracted

### Requirement: Feature is inert without declarations or config

With no `tester_services.json` files and none of the new config keys set, tester behavior SHALL be observably identical to pre-feature behavior, and the new config keys (`dockerProxyUrl`, `servicesBudgetMb`, `serviceImageAllowlist`) SHALL be optional in the fail-fast tester config schema.

#### Scenario: Zero-config deployment

- **WHEN** an instance upgrades to this version without touching config or data files
- **THEN** tester runs behave exactly as before and config validation passes

### Requirement: Boot removes orphaned service containers

At startup, when the tester is enabled with a docker proxy URL, the system SHALL remove every service container of every configured repo (name prefix `clack-svc-<repo>-`) before any tester run can start, and SHALL never act on the service launcher's own container (`clack-svc-launcher`) or on a container labelled as a repo service. The sweep SHALL be best effort: a failure is logged and never blocks startup.

#### Scenario: Containers left by a killed process

- **WHEN** the previous process was killed while a tester run had service containers running
- **AND** the system starts with the tester enabled and `tester.dockerProxyUrl` set
- **THEN** every `clack-svc-<repo>-*` container of a configured repo is stopped and removed
- **AND** the removed container names are logged

#### Scenario: Repo no longer configured

- **WHEN** a service container belongs to a repo that is no longer in the configuration
- **THEN** the boot sweep leaves it in place

#### Scenario: Proxy unreachable at boot

- **WHEN** the boot sweep cannot list or remove containers (proxy down, request error), or has not finished within its 10-second overall bound
- **THEN** the error or timeout is logged as a warning
- **AND** startup continues, and any remnant is still recovered by the next run's stale-container cleanup

#### Scenario: Tester disabled or no proxy

- **WHEN** the tester is disabled, or `tester.dockerProxyUrl` is unset
- **THEN** no boot sweep runs and no docker request is made

#### Scenario: Only service containers are touched

- **WHEN** the boot sweep runs
- **THEN** it removes only containers whose name starts with `clack-svc-<repo>-` for a configured repo
- **AND** never touches the service launcher (`clack-svc-launcher`), the app, Playwright or any other container

#### Scenario: Repo services survive the sweep

- **WHEN** the boot sweep runs while `clack-svc-repo-acme-app-db` runs, including for a configured repo named `repo`
- **THEN** that container is left running

### Requirement: Shared service declaration file

Services shared across tester runs and repositories MAY be declared once in `data/configuration/tester_shared_services.json` (or the `default_configuration` tier), validated with a zod schema. Each entry SHALL have the run-service fields plus optional `slotIsolation` (`"mysql"`, `"redis"` or `"typesense"`), and SHALL run as container `clack-svc-shared-<name>`. Repos use one only through a reference entry.

#### Scenario: Two repos share one MySQL

- **WHEN** the shared file declares `mysql` and two repos each reference it
- **THEN** runs for both repos use the single `clack-svc-shared-mysql` container, each in its own slot database

#### Scenario: MySQL isolation forbids root and database env

- **WHEN** a shared service declares `slotIsolation: "mysql"` and its `env` sets `MYSQL_ROOT_PASSWORD` or `MYSQL_DATABASE`
- **THEN** validation fails naming the service and the key

#### Scenario: Invalid shared file

- **WHEN** the shared file is malformed JSON or fails validation and a run's repo references a shared service
- **THEN** the run aborts before any workspace is acquired, naming the file and the failure

#### Scenario: Search index declared as shared

- **WHEN** the shared file declares a service with `slotIsolation: "typesense"`
- **THEN** validation passes, and one `clack-svc-shared-<name>` container serves every slot

### Requirement: Shared services live for the process lifetime

A shared service container SHALL outlive the tester runs that use it. The boot-time sweep SHALL remove every `clack-svc-shared-*` container and every configured repo's `clack-svc-<repo>-*` container except repo-service containers, so each process starts from fresh tester services.

#### Scenario: Next run reuses the shared container

- **WHEN** a tester run using a shared MySQL ends and another run starts, for the same or another repo
- **THEN** the second run reuses the same container

#### Scenario: Process restart

- **WHEN** Clack boots and tester service containers from a previous process exist
- **THEN** the boot sweep removes them, and leaves repo-service containers running

### Requirement: Shared services warm up at boot

When the tester is enabled and the control plane is configured, the system SHALL, after the boot sweep, start every declared shared service (each slot instance `1..maxConcurrent` for redis-isolated ones) in the background without blocking boot. A warm-up failure SHALL be logged and SHALL NOT fail boot; the next run start retries. Run services SHALL NOT be started at boot.

#### Scenario: Warm-up succeeds

- **WHEN** Clack boots with the tester enabled and a shared MySQL declared
- **THEN** the container is running before the first tester run is requested

#### Scenario: Warm-up fails

- **WHEN** the control plane is unreachable at boot
- **THEN** a warning is logged, boot continues, and the first tester run starts the shared services itself

### Requirement: Changed settings re-create a shared container only while no run is active

Each shared container SHALL carry a fingerprint of its declared settings (image, memoryMb, port, env, args, tmpfs, slotIsolation). When a run finds a fingerprint mismatch or a stopped container, and no other tester run is active and no baseline build is in flight, the container SHALL be re-created; a baseline build SHALL re-create one only while no tester run of any repo is active. Otherwise a reachable container SHALL be reused and the mismatch logged.

#### Scenario: Settings edited between runs

- **WHEN** an operator raises a shared service's `memoryMb` and the next run starts with no other run active
- **THEN** the container is removed and created with the new settings

#### Scenario: Settings edited during a concurrent run

- **WHEN** a run starts with a fingerprint mismatch while another tester run is active
- **THEN** the existing container is reused, a warning names the service, and the active run's data is untouched

#### Scenario: Baseline build while another repo's run is active

- **WHEN** a repo's baseline build finds a fingerprint mismatch while another repo's tester run is active
- **THEN** the existing container is reused and the running test's data is untouched

### Requirement: A replaced shared container's state is logged

Before an existing shared container is removed to be re-created, its state SHALL be inspected and logged with the service name, its status, exit code and finish time; an OOM kill SHALL be logged as a warning. A failed inspect SHALL be logged and SHALL NOT stop the replacement.

#### Scenario: OOM-killed container

- **WHEN** a shared container exited because it ran out of memory and is about to be re-created
- **THEN** a warning names the service and says it was OOM-killed, with its exit code and finish time

### Requirement: Per-slot MySQL isolation

For a `slotIsolation: "mysql"` shared service, the system SHALL generate the root password when it creates the container and keep it out of every prompt and tool result. At run start it SHALL drop and re-create database `tester_s<N>` for the run's slot N, and set user `tester_s<N>` to a new random password. That user gets all privileges on `tester_s<N>.*`, plus `SELECT`, `INSERT`, `UPDATE` and `DELETE` (no DDL) on the run's repo baseline database when one exists.

#### Scenario: Fresh slot database

- **WHEN** a run holding slot 2 starts
- **THEN** database `tester_s2` exists and is empty, and user `tester_s2` can connect with the password in the prompt

#### Scenario: Slot user cannot reach another slot

- **WHEN** user `tester_s2` queries or drops `tester_s1`
- **THEN** MySQL denies the statement

#### Scenario: Password rotates per run

- **WHEN** a run holding slot 1 ends and a new run takes slot 1
- **THEN** the new run's prompt carries a different password and the previous one no longer authenticates

#### Scenario: Slot user writes baseline rows but not schema

- **WHEN** user `tester_s1` inserts a row into `tester_base_<repo>`, and then alters one of its tables
- **THEN** the insert succeeds and the alter is denied

### Requirement: Per-slot Redis isolation

For a `slotIsolation: "redis"` shared service, the system SHALL run one long-lived container per slot, `clack-svc-shared-<name>-s<N>`, under the same lifecycle as other shared containers, and SHALL flush all of slot N's data at the start of a run holding slot N. No Redis key or db index is shared between slots, so apps need no prefix or db-index support.

#### Scenario: Fresh slot instance

- **WHEN** a run holding slot 2 starts while a run holding slot 1 is active
- **THEN** `clack-svc-shared-<name>-s2` is empty and `clack-svc-shared-<name>-s1` keeps its keys

#### Scenario: Budget counts every slot instance

- **WHEN** the budget guard sums shared memory and a redis-isolated service declares 64 MB with `maxConcurrent` 2
- **THEN** that service counts as 128 MB

### Requirement: Run services cap concurrency at one run per repo

While a repo declares any run service, the system SHALL reject a tester run for that repo when another tester run for the same repo is active, with the tester-busy message, because both runs would use the same container names. A repo that only references shared services SHALL have no per-repo limit beyond the slot cap.

#### Scenario: Second run on a repo with run services

- **WHEN** `maxConcurrent` is 2, a repo declares a run-service MySQL, and a run for that repo is active
- **THEN** a second run for the same repo is rejected with the tester-busy message before provisioning

#### Scenario: Second run on a shared-only repo

- **WHEN** `maxConcurrent` is 2, a repo only references shared services, and a run for that repo is active
- **THEN** a second run for the same repo is accepted on slot 2

### Requirement: Per-slot search-index isolation

For a `slotIsolation: "typesense"` shared service, the system SHALL, at the start of a run holding slot N, delete every collection whose name starts with `s<N>_`, and SHALL leave every other collection untouched.

#### Scenario: Slot collections reset

- **WHEN** a run holding slot 1 starts and collections `s1_products` and `base_products` exist
- **THEN** `s1_products` is deleted and `base_products` remains

