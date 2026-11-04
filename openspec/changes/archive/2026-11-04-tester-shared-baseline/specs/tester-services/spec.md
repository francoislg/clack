## MODIFIED Requirements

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

### Requirement: Tester prompt advertises running services

When services were provisioned, the tester system prompt SHALL include a TEST SERVICES section listing each service's name (the repo entry name), resolved host, port and image, plus the run's slot credentials for each isolated shared service. It SHALL state that run services are fresh and torn down at run end, and that shared services are shared with other runs and the slot's data was reset for this run. With no services the section SHALL be absent. For a repo with a baseline it SHALL instead name the run's data mode, say that the data is ready, and give the exact environment to export.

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

## ADDED Requirements

### Requirement: Per-slot search-index isolation

For a `slotIsolation: "typesense"` shared service, the system SHALL, at the start of a run holding slot N, delete every collection whose name starts with `s<N>_`, and SHALL leave every other collection untouched.

#### Scenario: Slot collections reset

- **WHEN** a run holding slot 1 starts and collections `s1_products` and `base_products` exist
- **THEN** `s1_products` is deleted and `base_products` remains
