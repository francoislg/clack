## MODIFIED Requirements

### Requirement: keyMissing returned when API key is unset

The plugin SHALL read `BRAVE_API_KEY` with `sdk.secrets.get`, from `<secure>/plugins/brave-image-search/.env`, and SHALL load even when it is unset. Until a key is added, `find_image` SHALL return `{ kind: "keyMissing", message }`, the message naming the missing config path, and SHALL NOT throw or log errors: `keyMissing` is the signal that lets trivia's visual research subflow move on.

#### Scenario: No key — keyMissing returned

- **GIVEN** `BRAVE_API_KEY` is absent from `<secure>/plugins/brave-image-search/.env`
- **WHEN** the tool is called
- **THEN** the tool returns `{ kind: "keyMissing", message: "<descriptive>" }` without making any HTTP requests

#### Scenario: Plugin loads without key

- **GIVEN** no Brave API key is configured at boot
- **WHEN** the plugin loads
- **THEN** the plugin loads successfully; the tool registers in the MCP server; subsequent calls return `keyMissing`
