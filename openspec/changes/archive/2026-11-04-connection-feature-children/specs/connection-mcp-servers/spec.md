## ADDED Requirements

### Requirement: Attach URL selects the usable children
When a connection-bound server's feature has children, every attach and re-attach SHALL add the feature's declared query parameter to the server URL, listing the turn's usable children comma-separated, unless every child is usable, in which case the parameter SHALL be omitted. The children SHALL be those evaluated at the turn's start, and in-turn token refreshes SHALL keep them.

#### Scenario: Some children usable
- **WHEN** a member's turn can use only `accounts` and `health`
- **THEN** the server is attached at its URL with `?tools=accounts,health`

#### Scenario: Every child usable
- **WHEN** an admin's turn can use every child
- **THEN** the server is attached at its declared URL with no `tools` parameter

#### Scenario: URL already has a query
- **WHEN** the declared URL is `https://mcp.acme.example/mcp?region=eu` and only `users` is usable
- **THEN** the server is attached at `https://mcp.acme.example/mcp?region=eu&tools=users`

#### Scenario: Next turn in another place
- **WHEN** a user attached the server in a DM with every child usable, then mentions Clack in a channel where only `accounts` is usable
- **THEN** the re-attach for the channel turn carries `?tools=accounts`

#### Scenario: Child removed upstream since the last Connect
- **WHEN** a turn's usable children include `licences`, which the server no longer has, and the server refuses the attach
- **THEN** the attach fails with the server's error as any failed attach does, and the next Connect's discovery drops `licences`
