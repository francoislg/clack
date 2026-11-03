## RENAMED Requirements

- FROM: `### Requirement: Docker control plane is a restricted socket proxy used by core code only`
- TO: `### Requirement: Docker control plane is the service launcher used by core code only`
- FROM: `### Requirement: Deploy provisions the proxy and reserves the services budget`
- TO: `### Requirement: Deploy provisions the service launcher and reserves the services budget`

## MODIFIED Requirements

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

### Requirement: Deploy provisions the service launcher and reserves the services budget

`scripts/gce-deploy.sh` SHALL, when `tester.enabled` is true in the local config, ensure the service launcher (fixed memory cap, `clack-ctl` network, no host port, image allowlist and budget from the local config) runs alongside the Playwright sidecar, recreating it when missing or when the app image, its allowlist or its budget changed, and SHALL remove it when the tester is disabled. The clack container's memory cap SHALL subtract the launcher reserve and `tester.servicesBudgetMb` in addition to the host and Playwright reserves.

#### Scenario: Tester enabled with a budget

- **WHEN** the deploy runs with `tester.enabled: true` and `tester.servicesBudgetMb: 512`
- **THEN** the launcher is running with its cap, and the clack container's cap equals total − host reserve − Playwright reserve − launcher reserve − 512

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
