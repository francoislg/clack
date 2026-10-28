## MODIFIED Requirements

### Requirement: Work fire records the empty outcome

The idler SHALL register an always-on `record_fire_outcome` tool (admin-gated like its sibling ledger tools) accepting `{ outcome: "empty" }`, which applies the window-keyed increment only when the ledger holds no open `candidate` or `idler` unit. When workable units exist, the tool SHALL leave the counter unchanged and return an error telling Claude to select one. The tool SHALL NOT be listed in the work spec's `requiredTools`.

#### Scenario: Empty fire increments via the tool

- **GIVEN** a work fire whose ledger holds no open `candidate` or `idler` unit
- **WHEN** Claude calls `record_fire_outcome({ outcome: "empty" })` and ends the fire
- **THEN** `consecutiveEmpty` for the current window has increased by 1

#### Scenario: A full ledger cannot be called empty

- **GIVEN** the ledger holds one open `idler` unit
- **WHEN** Claude calls `record_fire_outcome({ outcome: "empty" })`
- **THEN** `consecutiveEmpty` is unchanged
- **AND** the result is an error naming the workable count and telling Claude to select a unit

#### Scenario: Productive fires never call the tool

- **GIVEN** a work fire that advanced a unit
- **WHEN** the fire completes
- **THEN** `record_fire_outcome` is not called and `requiredTools` does not force it

### Requirement: Productive activity resets the counter in code

The `record_activity` tool handler SHALL reset `consecutiveEmpty` to 0 for every activity kind EXCEPT `parked` and `expired`. Parking and expiry record the disposal of a unit: the fire found nothing to advance, so they must not reset. The `failure` kind SHALL reset: a failed attempt proves workable work exists, and the signal must not accumulate toward a stop while a unit is retrying. The reset is code-level (inside the handler), never dependent on prompt cooperation.

#### Scenario: Opening a PR resets the counter

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `record_activity` is called with kind `pr_opened`
- **THEN** the stored `consecutiveEmpty` becomes 0

#### Scenario: Parking does not reset

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `record_activity` is called with kind `parked`
- **THEN** the stored `consecutiveEmpty` remains 2

#### Scenario: Expiry does not reset

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** the expiry sweep logs an `expired` activity entry
- **THEN** the stored `consecutiveEmpty` remains 2

#### Scenario: A failed attempt resets

- **GIVEN** stored `consecutiveEmpty: 2`
- **WHEN** `record_activity` is called with kind `failure`
- **THEN** the stored `consecutiveEmpty` becomes 0

## ADDED Requirements

### Requirement: Groomed outcome for a fire that moved its unit to a human

`record_fire_outcome` SHALL accept `outcome: "groomed"` for a work fire whose selected unit turned out to need a person and was marked `blocked: true`. A groomed outcome SHALL neither increment nor reset `consecutiveEmpty` and SHALL leave `pendingAsync` unchanged, so the next fire selects the next workable unit.

#### Scenario: Grooming leaves the counter alone

- **GIVEN** stored `consecutiveEmpty: 1`
- **WHEN** Claude marks its selected unit `blocked: true` and calls `record_fire_outcome({ outcome: "groomed" })`
- **THEN** the stored `consecutiveEmpty` remains 1

#### Scenario: Grooming fires do not trip the breaker

- **GIVEN** `stopAfterEmptyRounds: 3` and five workable units that each need a person
- **WHEN** five consecutive work fires each groom one unit
- **THEN** `nightBreaker.tripped` stays false through all five fires
