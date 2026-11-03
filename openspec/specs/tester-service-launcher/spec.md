# tester-service-launcher Specification

## Purpose
The service launcher is the only path from Clack to the Docker daemon for tester runs: it serves the service-container operations those runs need, validates every container they create, and takes its settings from the deploy.

## Requirements

### Requirement: Launcher serves only service-container operations

The service launcher SHALL answer only the Docker API calls service lifecycle code makes: ping, image inspect and pull, and create, start, stop, remove, inspect and list of containers named `clack-svc-*`. Every other request, including any call naming another container, SHALL be refused with 403 before reaching the Docker daemon.

#### Scenario: Inspect the app container

- **WHEN** a client requests `GET /containers/clack/json` from the launcher
- **THEN** the launcher answers 403 and the daemon receives nothing

#### Scenario: List containers

- **WHEN** lifecycle code lists containers
- **THEN** the response holds only `clack-svc-*` containers

#### Scenario: Exec

- **WHEN** a client requests `POST /containers/clack-svc-web-db/exec`
- **THEN** the launcher answers 403

### Requirement: Launcher validates every container create

A create request SHALL be refused unless its name is `clack-svc-<repo>-<name>`, its image is in the launcher's own allowlist, its memory and memory-swap are set and within its own budget alongside running service containers, its network is `clack-svc`, and its host config holds no binds, mounts other than tmpfs, privileged mode, added capabilities, devices, port bindings, or host/container pid, ipc, network or user namespaces.

#### Scenario: Valid service

- **WHEN** lifecycle code creates `clack-svc-web-db` from an allowlisted MySQL image with a 256 MB cap and a tmpfs data dir
- **THEN** the container is created

#### Scenario: Host bind requested

- **WHEN** a create request carries `HostConfig.Binds: ["/:/host"]`
- **THEN** the launcher answers 403 naming the field, and nothing is created

#### Scenario: Privileged requested

- **WHEN** a create request sets `HostConfig.Privileged: true`
- **THEN** the launcher answers 403

#### Scenario: Image outside the allowlist

- **WHEN** a create request names an image the launcher's allowlist lacks, even if Clack's config lists it
- **THEN** the launcher answers 403

#### Scenario: Budget exceeded

- **WHEN** a create request's memory would bring running service containers over the launcher's budget
- **THEN** the launcher answers 403

### Requirement: Launcher settings come from the deploy

The launcher SHALL take its image allowlist and memory budget from its own startup configuration, set by the deploy, and never from requests or from the app container.

#### Scenario: App container claims a wider allowlist

- **WHEN** the app's config lists an image the deploy did not pass to the launcher
- **THEN** a create for that image is refused
