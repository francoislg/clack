## MODIFIED Requirements

### Requirement: Provider registration
`sdk.registerConnectionProvider(spec)` SHALL validate the spec with zod: https `authorizeUrl`, `tokenUrl` and optional `revokeUrl`; a client id key name and an optional client secret key name; base scopes; optional authorize parameters; optional token parameters; an optional redirect path starting with `/`; optional account checks; a non-empty `apiHosts` list. A provider key already registered by another plugin SHALL be refused.

#### Scenario: Duplicate provider key
- **WHEN** a second plugin registers provider `google`
- **THEN** the registration is refused and logged

#### Scenario: Non-https endpoint
- **WHEN** a provider declares an `http://` token URL
- **THEN** the registration is refused

#### Scenario: Empty API host list
- **WHEN** a provider declares no `apiHosts`
- **THEN** the registration is refused

#### Scenario: Public client provider
- **WHEN** a provider declares a client id key, no client secret key, no account check, `redirectPath: "/callback"` and `tokenParams: [["resource", "https://mcp.acme.example"]]`
- **THEN** the registration succeeds

#### Scenario: Redirect path without a leading slash
- **WHEN** a provider declares `redirectPath: "callback"`
- **THEN** the registration is refused

#### Scenario: Token parameter naming a standard field
- **WHEN** a provider declares `tokenParams: [["client_id", "other"]]`
- **THEN** the registration is refused
