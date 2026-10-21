## ADDED Requirements

### Requirement: Plugin-registered reference kinds
`sdk.registerRefKind({ key, pattern, reader, mustOpen })` SHALL add a reference kind whose `pattern` (one capture group for the id) is matched against message text, including Slack `<url|label>` markup, and whose reader is one of the registering plugin's tools. A plugin kind SHALL follow the core kinds' listing, must-open and `resolveRefForReader` rules. No access check SHALL run at parse time.

#### Scenario: Kind with its reader available
- **WHEN** a DM message contains a URL matching a registered kind whose reader is available this turn
- **THEN** the REFERENCED SLACK ITEMS section lists it with that reader

#### Scenario: Reader not available
- **WHEN** the same URL appears in a channel where the reader isn't registered
- **THEN** no reference of that kind is listed

#### Scenario: Duplicate kind key
- **WHEN** a plugin registers a kind key it already registered, or the name of a core kind
- **THEN** the registration is refused and logged

#### Scenario: Pattern without exactly one capture group
- **WHEN** a plugin registers a kind whose `pattern` has zero or several capture groups
- **THEN** the registration is refused

#### Scenario: Reader owned by another plugin
- **WHEN** a plugin names a `reader` tool it did not register
- **THEN** the registration is refused

#### Scenario: Must-open kind in the current message
- **WHEN** the current message contains a ref of a kind registered with `mustOpen: true`
- **THEN** the prompt requires opening it with its reader before answering

#### Scenario: Ref handed to another reader
- **WHEN** a ref of a plugin kind is passed to a different reader tool
- **THEN** `resolveRefForReader` returns a redirect naming the kind's reader
