## MODIFIED Requirements

### Requirement: keyMissing returned when the token is unset

The plugin SHALL load successfully when no TMDB token is configured. It SHALL read `TMDB_READ_TOKEN` with `sdk.secrets.get` and SHALL NOT import core config. When the token is unset/blank, every tool call SHALL return `{ kind: "keyMissing", message: "<message naming TMDB_READ_TOKEN / <secure>/plugins/tmdb-image-search/.env>" }` without making any HTTP request.

#### Scenario: Token location

- **WHEN** an operator configures the token
- **THEN** `TMDB_READ_TOKEN` is set in `<secure>/plugins/tmdb-image-search/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` above)

#### Scenario: Unset token is silent

- **WHEN** the token is unset
- **THEN** the plugin does not throw, fail to load, or log errors

#### Scenario: No token — keyMissing returned

- **GIVEN** `sdk.secrets.get("TMDB_READ_TOKEN")` returns nothing
- **WHEN** any of the three tools is called
- **THEN** the tool returns `{ kind: "keyMissing", message: "<descriptive>" }` without any HTTP request

#### Scenario: Plugin loads without token

- **GIVEN** no token is configured at boot
- **WHEN** the plugin loads
- **THEN** the plugin loads successfully; all three tools register; subsequent calls return `keyMissing`
