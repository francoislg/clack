# Spec Delta

## MODIFIED Requirements

### Requirement: Collaborator members are observable

Every `ClackSdk` member representing a collaborator — a registration, an outbound effect, or an inbound query — SHALL be a vitest mock carrying its current default behavior. The collaborator set is defined by complement: every function-valued `ClackSdk` member that is not a renderer (see the renderers requirement), so a member later added to the interface is a collaborator by default. Wrapping preserves behavior, so a consumer that does not assert on calls SHALL observe no change.

#### Scenario: A registration is asserted

- **WHEN** a test boots a plugin against the fake and inspects `registerToolGroup` or `registerCronToolGroup`
- **THEN** the call's arguments are recorded and assertable

#### Scenario: An existing consumer is not disturbed

- **WHEN** a test that never touches the mock API runs against the rewritten fake
- **THEN** it passes unchanged, because the default implementation is the prior behavior

#### Scenario: An inbound query is programmed

- **WHEN** a test programs a return value on an inbound query member
- **THEN** the code under test receives it, without needing a construction-time override

### Requirement: Factory members are stable observation points

`registerToolGroup` and `registerCronToolGroup` SHALL return one handle per name, readable back through the mock's results, and throw on a repeated name as production does. `users.data(schema)` and `memory.data(schema)` SHALL return a fresh accessor per call, matching production, with every accessor sharing one backing store per fake — so state written by the code under test is readable through the production API regardless of which accessor instance wrote it.

#### Scenario: An on-demand server handle is reused

- **WHEN** the code under test calls `registerToolGroup` for a name and a test reads that call's returned handle
- **THEN** it is the handle the code under test used, and tools and instructions bound through it accumulate on one observable object
- **AND** a second registration of the same name throws, as in production

#### Scenario: Namespace accessors share one store

- **WHEN** the code under test merges data through its own `sdk.users.data(schema)` accessor and a test reads through a separately obtained accessor with the same schema
- **THEN** the test observes the merged state, because both accessors are views over the fake's single store
