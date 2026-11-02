## ADDED Requirements

### Requirement: Boot removes orphaned service containers

At startup, when the tester is enabled with a docker proxy URL, the system SHALL remove every container whose name starts with `clack-svc-`, for every repo, before any tester run can start. No tester run is live at boot, so every such container is an orphan of a run the previous process could not clean up. The sweep SHALL be best effort: a failure is logged and never blocks startup.

#### Scenario: Containers left by a killed process

- **WHEN** the previous process was killed while a tester run had service containers running
- **AND** the system starts with the tester enabled and `tester.dockerProxyUrl` set
- **THEN** every `clack-svc-*` container is stopped and removed
- **AND** the removed container names are logged

#### Scenario: Proxy unreachable at boot

- **WHEN** the boot sweep cannot list or remove containers (proxy down, request error), or has not finished within its 10-second overall bound
- **THEN** the error or timeout is logged as a warning
- **AND** startup continues, and any remnant is still recovered by the next run's stale-container cleanup

#### Scenario: Tester disabled or no proxy

- **WHEN** the tester is disabled, or `tester.dockerProxyUrl` is unset
- **THEN** no boot sweep runs and no docker request is made

#### Scenario: Only service containers are touched

- **WHEN** the boot sweep runs
- **THEN** it removes only containers whose name starts with `clack-svc-`
- **AND** never touches the app, Playwright, docker-proxy or any other container
