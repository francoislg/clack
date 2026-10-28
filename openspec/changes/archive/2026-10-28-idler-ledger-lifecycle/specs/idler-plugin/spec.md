## MODIFIED Requirements

### Requirement: Idle is the default over manufactured work

When the ledger holds no open `candidate` or `idler` unit, the work task SHALL end without acting and SHALL NOT invent activity to fill the fire. The behavior contract SHALL frame doing nothing as the correct, expected outcome of an empty ladder and SHALL NOT rank any productive kind as "better than idling." An empty fire SHALL record `record_fire_outcome({ outcome: "empty" })` before ending via skip.

#### Scenario: Busywork is not work

- **WHEN** the work task considers re-reviewing a pull request whose head commit is unchanged since the unit's last review, re-triaging a quiet unit with no new source activity, or re-posting an `@claude review this` trigger with no new commits
- **THEN** it performs none of them, since none is work
- **AND** the contract presents doing nothing as correct, not as a fallback to be avoided

#### Scenario: Emptiness is judged cheaply for the circuit breaker

- **WHEN** the work task determines a fire is empty
- **THEN** emptiness is determined from the `list_top_ideas` result alone (no workable unit returned), with no integration attach
- **AND** the recorded `empty` outcome lets the night circuit breaker observe consecutive empty fires

#### Scenario: No workable unit ends the fire

- **GIVEN** every open unit is at stage `human`
- **WHEN** the work task fires
- **THEN** it ends the fire without proposing a change, posting a review, or re-triggering a review
- **AND** no error is recorded, since doing nothing is the expected outcome

#### Scenario: Stale ladder ends the fire

- **GIVEN** every open unit is either blocked, already at its processed cursor, or has no fresh source activity, and the blocked units are at stage `human`
- **WHEN** the work task fires
- **THEN** it selects only among the workable units `list_top_ideas` returns, grooming each one that needs a person, and ends without proposing a change, posting a review, or re-triggering a review
- **AND** no error is recorded, since doing nothing is the expected outcome

#### Scenario: A selected unit that needs a person is groomed

- **GIVEN** the top workable unit's next step, on re-reading its references, needs a person (a merge, a reopen, a decision)
- **WHEN** the work task evaluates it
- **THEN** the unit is marked `blocked: true`, so its stage becomes `human`
- **AND** the fire records `record_fire_outcome({ outcome: "groomed" })` and ends without a second deep read

#### Scenario: Review of an unchanged PR is not manufactured work

- **GIVEN** the only otherwise-selectable unit is a review whose PR head is unchanged since the unit's last-reviewed cursor
- **WHEN** the work task evaluates it
- **THEN** the unit is marked `blocked`, so its stage becomes `human`
- **AND** the fire records `groomed` and ends without posting a redundant review

#### Scenario: Empty fire ends cheaply and records the outcome

- **GIVEN** `list_top_ideas` returns no unit
- **WHEN** the work task fires
- **THEN** the fire ends after `list_top_ideas` and `record_fire_outcome({ outcome: "empty" })` with no `attach_integration` call
- **AND** the response is skipped

## ADDED Requirements

### Requirement: Digest reports ledger health

`read_activity` SHALL return a `ledger` summary: open units counted by stage (`candidate`, `idler`, `human`), plus the window's `closed` and `expired` activity-entry counts. `upsert_idea` SHALL append a `closed` entry when it closes an open unit; the sweep appends `expired` entries. The digest SHALL end its body, before the spend line, with one ledger-health line copying those counts. Each expired unit SHALL be listed with its reason, or summarized by count and reason when more than ten expired.

#### Scenario: Health line reflects the window

- **GIVEN** the ledger holds 3 `candidate`, 4 `idler`, and 12 `human` open units, and the window logged 2 closures and 5 expiries
- **WHEN** the summary fires
- **THEN** the digest's health line reports open 19 (3 candidate, 4 idler, 12 human), closed 2, and expired 5

#### Scenario: Silent expiry is visible only in the digest

- **GIVEN** a unit sourced from a Slack message expired overnight
- **WHEN** the summary fires
- **THEN** the digest lists that unit as expired with the reason "no human activity"
- **AND** no other Slack message about the expiry was posted

#### Scenario: A large expiry batch is summarized

- **GIVEN** the window logged 15 expiries: 12 with "no human activity" and 3 with "never triaged"
- **WHEN** the summary fires
- **THEN** the digest reports the expiries as counts per reason (12 and 3) instead of listing all 15
