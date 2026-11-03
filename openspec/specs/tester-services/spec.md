# tester-services Specification

## Purpose

Per-repo service containers for tester ("test this PR") runs: a repository declares the backing services its tests need (MySQL, Redis, …) in a `tester_services.json` file, and Clack provisions them for the run through a restricted docker-socket-proxy control plane — guarded by an image allowlist, a memory budget, and a container-name namespace — then tears them down when the run ends. Fully inert until both an operator configures the control plane and a repo declares services.

## Requirements

### Requirement: Per-repo service declaration file

A repository MAY declare service containers its tester runs need in `data/configuration/<repo>/tester_services.json` (or the `default_configuration` tier), resolved through the two-tier instruction chain. The file SHALL be validated with a zod schema.

#### Scenario: Schema fields

- **WHEN** `tester_services.json` is validated
- **THEN** `services` is an array of entries with required `name` (`/^[a-z0-9-]+$/`, unique within the file), `image` (non-empty string), `memoryMb` (positive integer), and `port` (1–65535)
- **AND** optional `env` (string→string map), `args` (string array), and `tmpfs` (string array of absolute container paths, each starting with `/`)

#### Scenario: File absent

- **WHEN** a tester run starts for a repo with no `tester_services.json` in either tier
- **THEN** no services are provisioned and the run proceeds exactly as before this feature

#### Scenario: Valid file

- **WHEN** a tester run starts for a repo whose `tester_services.json` parses and validates
- **THEN** the declared services are provisioned before workspace acquisition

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

The system SHALL enforce three guards before provisioning: (1) every declared `image` MUST appear in `tester.serviceImageAllowlist`; (2) the sum of declared `memoryMb` MUST NOT exceed `tester.servicesBudgetMb`; (3) lifecycle code SHALL only create, stop, or remove containers whose name starts with `clack-svc-`, and container names are derived (`clack-svc-<repo>-<name>`), never configurable.

#### Scenario: Image not allowlisted

- **WHEN** a declared service's image is absent from `tester.serviceImageAllowlist`
- **THEN** the run aborts naming the offending image, and nothing is pulled or created

#### Scenario: Budget exceeded

- **WHEN** the sum of declared `memoryMb` exceeds `tester.servicesBudgetMb`
- **THEN** the run aborts naming the declared total and the budget, and nothing is created

#### Scenario: Foreign container untouched

- **WHEN** teardown runs on a VM that also hosts containers not named `clack-svc-*` (e.g. `clack`, `clack-playwright`)
- **THEN** those containers are never stopped or removed by service lifecycle code

### Requirement: Services are provisioned before acquisition and ready before the run starts

After the tester slot is claimed and before any worktree is acquired, the system SHALL provision each declared service and wait for it to be ready, all-or-nothing: if any service fails to pull, create, start, or become ready, ALL containers provisioned for the run SHALL be torn down, the run SHALL abort with a clear error, and the tester slot SHALL be released.

#### Scenario: Readiness timeout

- **WHEN** a started service never accepts TCP connections within the 60-second bounded wait
- **THEN** the run aborts with an error naming the service, provisioned containers are torn down, and the tester slot is released

#### Scenario: Image pull failure

- **WHEN** pulling a declared image fails (network error, image not found)
- **THEN** the run aborts with an error naming the image, any already-provisioned containers are torn down, and the tester slot is released
- **AND** a partial service set never reaches the tester

#### Scenario: Concurrent run rejected before provisioning

- **WHEN** a tester run is requested while the slot cap is already held
- **THEN** it is rejected by the existing tester-slot gate before any service provisioning starts, so concurrent runs never contend for the same service containers
- **AND** service provisioning relies on the tester slot for serialization

### Requirement: Service provisioning steps

For each declared service the system SHALL remove any stale `clack-svc-<repo>-*` container, pull the image if absent, create the container with a hard memory cap (`memoryMb` as both memory and memory-swap), declared tmpfs mounts, env, args, and `NetworkMode: "clack-svc"`, start it, and probe readiness — ready when a TCP connection to `clack-svc-<repo>-<name>:<port>` is accepted — within a 60-second bounded wait per service.

#### Scenario: Cold start

- **WHEN** a tester run starts for a repo declaring MySQL and Redis and no service containers exist
- **THEN** both containers are created on the `clack-svc` network with their declared memory caps and are TCP-reachable from the app container before the worktree is acquired

#### Scenario: Stale container from a crashed prior run

- **WHEN** a `clack-svc-<repo>-<name>` container already exists at provisioning time
- **THEN** it is removed and recreated fresh, so the run starts from a clean (empty) service state

#### Scenario: Browser cannot reach services

- **WHEN** a page in the Playwright sidecar requests a service host
- **THEN** the name does not resolve

### Requirement: Services are torn down on every run exit path

Service containers SHALL be stopped and removed in the same guaranteed-release site as the tester slot, covering normal completion, delivery-gate failure, execution errors, timeouts, and user cancellation.

#### Scenario: Normal completion

- **WHEN** a tester run with services completes and delivers
- **THEN** all `clack-svc-<repo>-*` containers for the run are stopped and removed

#### Scenario: Timeout or crash mid-run

- **WHEN** the run times out or the execution throws after services were provisioned
- **THEN** the same teardown runs and no service container outlives the run

#### Scenario: Partial teardown failure

- **WHEN** stopping or removing a service container fails (container already gone, proxy error)
- **THEN** teardown of the remaining containers proceeds, the errors are logged, and slot release is never blocked — any remnant is recovered by the next run's stale-container cleanup

### Requirement: Tester prompt advertises running services

When services were provisioned, the tester system prompt SHALL include a TEST SERVICES section listing each service's name, resolved host (`clack-svc-<repo>-<name>`), port, and image, stating that the instances are fresh and empty, and directing the tester to wire the app per the repository test instructions. When no services were provisioned the section SHALL be absent.

#### Scenario: Services running

- **WHEN** the prompt is assembled for a run whose services started
- **THEN** it contains one line per service with resolved host and port

#### Scenario: No services

- **WHEN** the prompt is assembled for a repo with no declaration file
- **THEN** no TEST SERVICES section appears and the prompt is byte-identical to pre-feature output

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

At startup, when the tester is enabled with a docker proxy URL, the system SHALL remove every service container of every configured repo (name prefix `clack-svc-<repo>-`) before any tester run can start, and SHALL never act on the service launcher's own container (`clack-svc-launcher`). No tester run is live at boot, so every such service container is an orphan of a run the previous process could not clean up. The sweep SHALL be best effort: a failure is logged and never blocks startup.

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
