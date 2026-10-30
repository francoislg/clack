## ADDED Requirements

### Requirement: clackQuery exposes its Query

`clackQuery` SHALL accept an optional `onQuery(query)` callback and call it with the SDK `Query` right after the SDK `query()` call returns, before any message is yielded, as `clackSession` does. A caller that omits it gets the same stream as before.

#### Scenario: Callback receives the live Query

- **WHEN** a caller passes `onQuery` to `clackQuery`
- **THEN** it is called once with the `Query` the SDK returned, before the first message is yielded

#### Scenario: Omitted callback changes nothing

- **WHEN** a caller omits `onQuery`
- **THEN** `clackQuery` behaves exactly as without the parameter
