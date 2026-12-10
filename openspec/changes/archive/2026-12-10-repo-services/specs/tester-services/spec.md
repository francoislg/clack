## MODIFIED Requirements

### Requirement: Guard rails bound what services can run

The system SHALL enforce three guards before provisioning: (1) every run and shared service `image` MUST appear in `tester.serviceImageAllowlist`; (2) the run's run-service `memoryMb` plus every shared service's and the repository's repo services' `memoryMb` MUST NOT exceed `tester.servicesBudgetMb`; (3) lifecycle code SHALL only create, stop, or remove containers whose name starts with `clack-svc-`, with derived names (`clack-svc-<repo>-<name>`, `clack-svc-shared-<name>`, `clack-svc-repo-<repo>-<name>`), never configurable.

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

### Requirement: Shared services live for the process lifetime

A shared service container SHALL outlive the tester runs that use it. The boot-time sweep SHALL remove every `clack-svc-shared-*` container and every configured repo's `clack-svc-<repo>-*` container except repo-service containers, so each process starts from fresh tester services.

#### Scenario: Next run reuses the shared container

- **WHEN** a tester run using a shared MySQL ends and another run starts, for the same or another repo
- **THEN** the second run reuses the same container

#### Scenario: Process restart

- **WHEN** Clack boots and tester service containers from a previous process exist
- **THEN** the boot sweep removes them, and leaves repo-service containers running
