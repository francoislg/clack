# repo-services Specification

## Purpose
Long-lived service containers a repository declares once and Clack manages, shared by the repository's worker and tester runs: their declaration, lifecycle, how runs reach them, and what runs get.

## Requirements
### Requirement: Per-repo service declaration

A repository MAY declare repo services in `data/configuration/<repo>/services.json` (or the `default_configuration` tier), validated with a zod schema. Each service SHALL have a name, image, `memoryMb` and container `port`, and MAY have a fixed `hostPort`, container `env`, `args`, `tmpfs` and `runEnv`: env var names mapped to templates over `{host}` and `{port}`. Names SHALL be unique and `runEnv` keys SHALL be uppercase env var names.

#### Scenario: Valid declaration

- **WHEN** `services.json` for `acme-app` declares `db` with image `mongo:8`, port 27017 and `runEnv` `ACME_DB_URL = "mongodb://{host}:{port}"`
- **THEN** the declaration loads with one service

#### Scenario: Invalid file

- **WHEN** `services.json` is malformed JSON or fails validation
- **THEN** every worker and tester run of that repo gets an error naming the file and the failure, as a service that cannot be made ready

#### Scenario: Unknown placeholder

- **WHEN** a `runEnv` template uses a placeholder other than `{host}` or `{port}`
- **THEN** validation fails naming the service and the key

### Requirement: One managed container per declared service

The system SHALL run each declared service as one long-lived container `clack-svc-repo-<repo>-<name>`, labelled as a repo service, with its repository's name and with a fingerprint of its declared settings, with restart policy `unless-stopped`, created through the service launcher. All worker and tester runs of the repository SHALL share it.

#### Scenario: Two runs share the database

- **WHEN** a worker run and a tester run of `acme-app` run at the same time
- **THEN** both use the single `clack-svc-repo-acme-app-db` container

#### Scenario: Docker restarts

- **WHEN** the Docker daemon restarts
- **THEN** the repo-service containers start again without Clack

### Requirement: Access mode decides how runs reach services

The system SHALL reach repo services in one of two access modes, set by `tester.serviceAccess` or, when unset, by whether Clack runs in a container: `network` puts the container on `clack-svc` and gives runs its container name and port; `loopback` publishes the container port on `127.0.0.1` and gives runs `127.0.0.1` and the published host port, which Docker picks unless the service fixes `hostPort`.

#### Scenario: Clack on the host

- **WHEN** Clack runs outside a container and `tester.serviceAccess` is unset
- **THEN** `db` is published on `127.0.0.1` and runs get `{host}` = `127.0.0.1` and `{port}` = the published port

#### Scenario: Clack in a container

- **WHEN** Clack runs in a container and `tester.serviceAccess` is unset
- **THEN** `db` is not published and runs get `{host}` = `clack-svc-repo-acme-app-db` and `{port}` = 27017

#### Scenario: Fixed host port taken

- **WHEN** a service fixes `hostPort` 27017 and that port is already in use on the host
- **THEN** creating the container fails, and the error names the service and the port

### Requirement: Services are ready before a run's agent starts

Before a worker or tester run of a repository with repo services starts its agent, the system SHALL ensure every declared service: reuse a running container whose fingerprint matches and that accepts TCP connections, start a stopped one, and otherwise create it, pulling the image if absent, then wait up to 60 seconds for TCP. Ensures of the same repository SHALL run one at a time.

#### Scenario: First run of the day

- **WHEN** a worker run of `acme-app` starts and no `clack-svc-repo-acme-app-*` container exists
- **THEN** the containers are created and accept TCP connections before the agent starts

#### Scenario: Warm services

- **WHEN** a tester run starts and every repo-service container is running with the current settings and accepts TCP connections
- **THEN** nothing is created, pulled or removed

#### Scenario: Two runs start together

- **WHEN** two runs of `acme-app` start at the same moment with no containers
- **THEN** each service is created once, and both runs get the same endpoints

### Requirement: A changed declaration re-creates a service only while the repository is idle

When an ensure finds a fingerprint mismatch and no other worker or tester run of the repository is live, the system SHALL remove the container with its anonymous volumes and create it from the current declaration. While another run of the repository is live, it SHALL keep the existing container, log a warning, and use it.

#### Scenario: Image bumped while idle

- **WHEN** the declaration changes `db` to `mongo:9` and a run starts with no other run of the repo live
- **THEN** the old container is removed and a `mongo:9` container is created

#### Scenario: Image bumped while a run is live

- **WHEN** the declaration changes and another run of the repo is live
- **THEN** the run uses the existing container, and the mismatch is logged

### Requirement: Runs get the services' env

The system SHALL render each service's `runEnv` templates with its endpoint and pass the result, plus `CLACK_SERVICE_SLOT` set to the run's workspace folder name, into the run's environment, so every Bash command of the run sees them. These values SHALL NOT be credential values: the declaration holds only values safe to show in prompts and logs.

#### Scenario: Worker shell

- **WHEN** a worker run on workspace `worker-2` of `acme-app` runs `echo $ACME_DB_URL $CLACK_SERVICE_SLOT` in loopback mode
- **THEN** it prints `mongodb://127.0.0.1:<published port>` and `worker-2`

### Requirement: Prompts advertise the services

When a repository has repo services, the worker and tester system prompts SHALL include a SERVICES section listing each service's name, image, endpoint and `runEnv` names, the slot key, and that keeping each workspace's data apart is the repository's job, keyed by `CLACK_SERVICE_SLOT`, per its own instructions. The section SHALL say not to start, stop or remove service containers.

#### Scenario: Tester prompt

- **WHEN** a tester run of `acme-app` starts with `db` ready
- **THEN** its system prompt lists `db`, its endpoint, `ACME_DB_URL` and the slot key

#### Scenario: Repo without services

- **WHEN** a run's repository has no `services.json`
- **THEN** its prompts have no SERVICES section

### Requirement: Service failures stop tester runs and warn worker runs

When a repo service cannot be made ready, a tester run SHALL abort before acquiring a workspace with an error naming the service and the reason, and the owner SHALL get a DM when they are not the requester. A worker run SHALL continue: its SERVICES section SHALL name each unavailable service and the reason, and its run env SHALL omit that service's `runEnv`.

#### Scenario: Tester run with the database down

- **WHEN** a tester run starts and `db` never accepts TCP connections within 60 seconds
- **THEN** the run aborts before acquiring a workspace, with an error naming `db`

#### Scenario: Worker run with the database down

- **WHEN** a worker run starts and `db` cannot be created because the launcher is unreachable
- **THEN** the run starts, its prompt says `db` is unavailable and why, and `ACME_DB_URL` is not set

### Requirement: Repo services are bounded by the launcher settings

Repo-service images MUST be in `tester.serviceImageAllowlist`, and the declared memory of a repository's repo services plus any tester run and shared services MUST NOT exceed `tester.servicesBudgetMb`. Repo services SHALL need `tester.dockerProxyUrl` and SHALL work whether or not `tester.enabled` is on.

#### Scenario: Image not allowlisted

- **WHEN** a declared repo-service image is absent from `tester.serviceImageAllowlist`
- **THEN** nothing is pulled or created, and the failure names the image

#### Scenario: Tester disabled

- **WHEN** `tester.enabled` is off, `tester.dockerProxyUrl` is set and a worker run of a repo with `services.json` starts
- **THEN** its services are ensured and its run gets their env

#### Scenario: No launcher configured

- **WHEN** a repository declares services and `tester.dockerProxyUrl` is unset
- **THEN** the services are unavailable, with a reason naming the missing setting

### Requirement: Repo services outlive Clack processes

The system SHALL NOT remove repo-service containers at boot or when a run ends. It SHALL remove a repository's repo-service container only when re-creating it, or when an ensure for that repository finds a `clack-svc-repo-<repo>-*` container whose service is no longer declared.

#### Scenario: Clack restarts

- **WHEN** Clack restarts while `clack-svc-repo-acme-app-db` runs
- **THEN** the container keeps running with its data, and the next run reuses it

#### Scenario: Another repository with an overlapping name

- **WHEN** repositories `app` and `app-web` both have repo services and a run of `app` starts
- **THEN** none of `app-web`'s containers is removed or re-created

#### Scenario: Service dropped from the declaration

- **WHEN** `cache` is removed from `services.json` and the next run of the repo starts
- **THEN** `clack-svc-repo-acme-app-cache` is removed

