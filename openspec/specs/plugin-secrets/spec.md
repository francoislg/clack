# plugin-secrets Specification

## Purpose
Per-plugin secrets: each plugin reads its own keys from a file in the credentials directory through the SDK, core reads a named plugin's keys through one reader, and the bundled plugins' keys move there from the shared env file at startup.

## Requirements
### Requirement: Per-plugin secrets file
Each plugin SHALL have its secrets in `<secure>/plugins/<name>/.env` (directory `0700`, file `0600`). `sdk.secrets.get(key)` SHALL return the value of `key` from the calling plugin's file only, or `undefined` when absent. The file SHALL be re-read on change. Every returned value SHALL be registered with the secret-redaction registry.

#### Scenario: Plugin reads its own key
- **WHEN** the brave plugin calls `sdk.secrets.get("BRAVE_API_KEY")` and its file defines it
- **THEN** the value is returned

#### Scenario: Plugin asks for another plugin's key
- **WHEN** the brave plugin calls `sdk.secrets.get("TMDB_READ_TOKEN")`, which only the tmdb plugin's file defines
- **THEN** `undefined` is returned

#### Scenario: No secrets file
- **WHEN** a plugin has no secrets file
- **THEN** `get` returns `undefined` and nothing is logged

#### Scenario: Unreadable or malformed file
- **WHEN** a plugin's secrets file exists but can't be read, or has lines that don't parse
- **THEN** a warning is logged, unparsed lines are skipped, and `get` never throws

### Requirement: Core reads a named plugin's secrets
Core SHALL expose one reader, `readPluginSecret(pluginName, key)`, that `sdk.secrets.get` binds to the calling plugin and that core modules use directly. It SHALL apply the same parsing, reload and redaction registration. It SHALL NOT be reachable from the plugin SDK surface. It SHALL refuse a plugin name that is not a plain folder name, and a resolved path (symlinks followed) outside `<secure>/plugins/`.

#### Scenario: Path-like plugin name
- **WHEN** `readPluginSecret("../auth", "SLACK_BOT_TOKEN")` is called
- **THEN** it throws and reads nothing

#### Scenario: Symlinked plugin folder
- **GIVEN** `<secure>/plugins/google` is a link to a directory outside `<secure>/plugins/`
- **WHEN** `readPluginSecret("google", "GOOGLE_OAUTH_CLIENT_SECRET")` is called
- **THEN** it throws and reads nothing

#### Scenario: Core reads a plugin's client secret
- **WHEN** a core module calls `readPluginSecret("google", "GOOGLE_OAUTH_CLIENT_SECRET")` and the google plugin's file defines it
- **THEN** the value is returned and registered for redaction

### Requirement: Bundled plugin keys move out of the shared env file
A startup step, run at every boot before plugins load, SHALL move `BRAVE_API_KEY`, `TMDB_READ_TOKEN`, `GEMINI_API_KEY`, `GIPHY_API_KEY` and `GIF_TENOR_API_KEY` from `<secure>/auth/.env` into their plugins' secrets files. Each value SHALL be written and read back before it is removed from the shared file. Absent keys are skipped. Running it again SHALL change nothing.

#### Scenario: Upgrade with a Giphy key
- **WHEN** the shared env file defines `GIPHY_API_KEY` and the giphy plugin has no secrets file
- **THEN** after boot the key exists only in `<secure>/plugins/giphy/.env`

#### Scenario: Key already in the plugin file
- **GIVEN** both the shared file and the giphy plugin's file define `GIPHY_API_KEY`
- **WHEN** the step runs
- **THEN** the plugin file's value is kept and the shared file's copy is removed

#### Scenario: Plugin file can't be written
- **WHEN** writing a plugin's secrets file fails
- **THEN** the key stays in the shared file, a warning names the key and plugin, and the other keys still move
