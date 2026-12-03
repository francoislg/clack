## ADDED Requirements

### Requirement: Workers section shows queued tester runs

The Home Tab Workers section SHALL show tester runs waiting for a slot next to the active tester-runs line, above the per-repo containers: their count and, for each, its repository, branch and queue position. With nothing active or queued, no tester line SHALL show.

#### Scenario: Run active and runs queued

- **GIVEN** one tester run holds the only slot and two tester runs are queued
- **WHEN** an admin opens the Home Tab
- **THEN** the tester line shows the active run, then the two queued runs with their repository, branch and position

#### Scenario: Nothing active or queued

- **WHEN** no tester run is active or queued
- **THEN** the Workers section shows no tester line
