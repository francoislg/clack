## MODIFIED Requirements

### Requirement: Tester concurrency is capped

Tester runs SHALL be capped at `tester.maxConcurrent` (default 1). Each run SHALL hold the lowest free slot in `1..maxConcurrent` until it ends. A repository with run services SHALL have at most one active run. A run that cannot start, because no slot is free or its repository's single run is active, SHALL wait in a FIFO tester queue with no depth limit, holding no worker, service or browser, and SHALL start when it can.

#### Scenario: Concurrent test requests exceed the cap

- **WHEN** a tester run is requested while `maxConcurrent` runs are active
- **THEN** the request joins the tester queue, its requester is told it is queued with its position, no service or workspace is touched, and running tests are unaffected

#### Scenario: Queued run starts when a slot frees

- **GIVEN** a tester run is queued
- **WHEN** an active tester run ends, whatever its outcome
- **THEN** the first queued run that can use the freed slot takes it and starts, and only then takes or borrows its worker

#### Scenario: Exclusive repository does not block other repositories

- **GIVEN** a repository with run services has an active tester run, the head of the queue is another run for that repository, and a later queued run targets a different repository
- **WHEN** a slot frees
- **THEN** the run for the different repository starts, and the head of the queue keeps its place until its repository's run ends

#### Scenario: Backstop starts a missed hand-off

- **GIVEN** a tester run is queued and a slot it can use is free
- **WHEN** the change-monitor tick runs
- **THEN** the queued run takes the slot and starts

#### Scenario: Slot numbers are reused

- **WHEN** `maxConcurrent` is 2, runs hold slots 1 and 2, and the run on slot 1 ends
- **THEN** the next accepted run holds slot 1

#### Scenario: Slot released on every exit path

- **WHEN** a tester run completes, fails, times out, or is cancelled
- **THEN** its slot is free for the next run, and the tester queue is drained
