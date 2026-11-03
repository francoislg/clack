## MODIFIED Requirements

### Requirement: Tester concurrency is capped

Tester runs SHALL be capped at a configurable concurrency, `tester.maxConcurrent` (default 1), because each run adds a browser plus the application dev server on top of the worker and Claude. Each accepted run SHALL hold the lowest free slot number in `1..maxConcurrent` until it ends; a request while every slot is held SHALL be rejected with the tester-busy message, and running tests SHALL be unaffected.

#### Scenario: Concurrent test requests exceed the cap

- **WHEN** a tester run is requested while `maxConcurrent` runs are active
- **THEN** the request is rejected with the tester-busy message before any service or workspace is touched, and running tests are unaffected

#### Scenario: Slot numbers are reused

- **WHEN** `maxConcurrent` is 2, runs hold slots 1 and 2, and the run on slot 1 ends
- **THEN** the next accepted run holds slot 1

#### Scenario: Slot released on every exit path

- **WHEN** a tester run completes, fails, times out, or is cancelled
- **THEN** its slot is free for the next run
