## MODIFIED Requirements

### Requirement: Auto-detect GitHub App Credentials for MCP

The system SHALL automatically configure a GitHub MCP server when GitHub App credentials are present.

#### Scenario: GitHub credentials exist and no manual MCP override
- **WHEN** `<secure>/auth/github.json` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below) exists and is valid
- **AND** `mcp.json` does not contain a `github` key
- **THEN** the system injects a GitHub MCP server entry into the MCP servers passed to Claude
- **AND** the entry uses the `github-mcp-server` binary with `stdio` transport
- **AND** the entry includes a fresh installation token as `GITHUB_PERSONAL_ACCESS_TOKEN`

#### Scenario: GitHub credentials missing
- **WHEN** `<secure>/auth/github.json` does not exist
- **THEN** the system does not inject a GitHub MCP server
- **AND** MCP loading proceeds with only the servers defined in `mcp.json`

#### Scenario: Manual github MCP entry takes precedence
- **WHEN** `mcp.json` contains a key named `github`
- **THEN** the system uses the manually configured entry
- **AND** does not inject an auto-configured GitHub MCP server
