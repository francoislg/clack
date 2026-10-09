## MODIFIED Requirements

### Requirement: keyMissing returned when the token is unset

The plugin SHALL load successfully when no TMDB token is configured. It SHALL read the token from `process.env.TMDB_READ_TOKEN` (set in `<secure>/auth/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below)) and SHALL NOT import core config. When the token is unset/blank, every tool call SHALL return `{ kind: "keyMissing", message: "<message naming TMDB_READ_TOKEN / <secure>/auth/.env>" }` without making any HTTP request. The plugin SHALL NOT throw, fail to load, or log errors when the token is unset.

#### Scenario: No token — keyMissing returned

- **GIVEN** `process.env.TMDB_READ_TOKEN` is unset
- **WHEN** any of the three tools is called
- **THEN** the tool returns `{ kind: "keyMissing", message: "<descriptive>" }` without any HTTP request

#### Scenario: Plugin loads without token

- **GIVEN** no token is configured at boot
- **WHEN** the plugin loads
- **THEN** the plugin loads successfully; all three tools register; subsequent calls return `keyMissing`
