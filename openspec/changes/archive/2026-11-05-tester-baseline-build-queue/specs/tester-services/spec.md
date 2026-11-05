## MODIFIED Requirements

### Requirement: Changed settings re-create a shared container only while no run is active

Each shared container SHALL carry a fingerprint of its declared settings (image, memoryMb, port, env, args, tmpfs, slotIsolation). When a run finds a fingerprint mismatch or a stopped container, and no other tester run is active and no baseline build is in flight, the container SHALL be re-created; a baseline build SHALL re-create one only while no tester run of any repo is active. Otherwise a reachable container SHALL be reused and the mismatch logged. Before an existing container is removed, its state SHALL be inspected, and an OOM kill SHALL be logged with the service name.

#### Scenario: Settings edited between runs

- **WHEN** an operator raises a shared service's `memoryMb` and the next run starts with no other run active
- **THEN** the container is removed and created with the new settings

#### Scenario: Settings edited during a concurrent run

- **WHEN** a run starts with a fingerprint mismatch while another tester run is active
- **THEN** the existing container is reused, a warning names the service, and the active run's data is untouched

#### Scenario: Baseline build while another repo's run is active

- **WHEN** a repo's baseline build finds a fingerprint mismatch while another repo's tester run is active
- **THEN** the existing container is reused and the running test's data is untouched

#### Scenario: OOM-killed container

- **WHEN** a shared container exited because it ran out of memory and is about to be re-created
- **THEN** a warning names the service and says it was OOM-killed, with its exit code and finish time
