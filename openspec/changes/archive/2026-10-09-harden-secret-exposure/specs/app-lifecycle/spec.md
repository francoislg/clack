## MODIFIED Requirements

### Requirement: Lifecycle Module

The system SHALL provide a centralized lifecycle module (`src/lifecycle.ts`) that manages all cacheable state and schedulers.

#### Scenario: startAll initializes the app
- **WHEN** `startAll(app)` is called during boot (after Bolt app is created and started)
- **THEN** it starts the sync scheduler, cleanup scheduler, config watcher (if enabled), completion monitor, and cron scheduler (if enabled)
- **AND** returns stop handles for the shutdown sequence

#### Scenario: stopAll tears down cleanly
- **WHEN** `stopAll()` is called during shutdown
- **THEN** it stops all schedulers, watchers, and monitors
- **AND** does NOT stop the Bolt app (that is handled separately)

#### Scenario: restartAll performs soft restart
- **WHEN** `restartAll(app)` is called
- **THEN** it executes the restart sequence:
  1. Reload env vars from `<secure>/auth/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below) (dotenv with override)
  2. Reload config via `loadConfig(undefined, true)` — if this fails, abort and throw without stopping anything
  3. Stop all schedulers, watchers, config watcher, and completion monitor
  4. Reset all module caches (MCP, tool mappings, roles, user preferences, github token, auto-respond, cron jobs)
  5. Reload GitHub credentials (`loadGitHubCredentials()`)
  6. Validate instruction files
  7. Initialize and sync repositories
  8. Ensure worktree directories (if changes workflow enabled)
  9. Start all schedulers, watchers, config watcher, completion monitor, and cron scheduler
- **AND** returns a summary object with reload results

#### Scenario: Restart aborts on config validation failure
- **WHEN** `restartAll()` calls `loadConfig(undefined, true)`
- **AND** the config file fails validation
- **THEN** the function throws the validation error
- **AND** no schedulers are stopped or caches reset
- **AND** the app continues running with the previous configuration

#### Scenario: Restart tolerates non-critical failures
- **WHEN** `restartAll()` encounters an error during repository sync or MCP testing
- **THEN** it logs the error and continues with the remaining restart steps
- **AND** includes the failure in the returned summary
