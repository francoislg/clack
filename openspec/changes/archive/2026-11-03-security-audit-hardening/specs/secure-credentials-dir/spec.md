## MODIFIED Requirements

### Requirement: Protected roots for MCP servers

The protected roots SHALL be the credentials directory, the Claude config directory (which holds the CLI credential), the repositories directory, and Clack's runtime data folders the agent file hook denies (sessions, worktree sessions, state, backups, plugin data). The downloads root is not protected, since per-session download folders are handed to MCP servers. An env value that resolves to a regular file inside the credentials directory SHALL be allowed. A refused server SHALL be unavailable to both always-on loading and on-demand attach.

#### Scenario: Server rooted at the repositories directory

- **WHEN** `mcp.json` declares a stdio server whose arg names the repositories directory
- **THEN** the server is refused and is not available to always-on loading or on-demand attach

#### Scenario: Server rooted inside the Claude config directory

- **WHEN** a server's command or arg names a path inside the Claude config directory
- **THEN** the server is refused

#### Scenario: Server rooted at the sessions folder

- **WHEN** a server's arg names `data/sessions`
- **THEN** the server is refused

## ADDED Requirements

### Requirement: MCP check covers embedded paths and remote servers

The MCP check SHALL also refuse a stdio server when any arg, or any `--opt=value` / `key=value` part of an arg, contains a protected-root path as a substring after canonicalizing its path-like tokens (bind mounts such as `-v /src:/dst` or `type=bind,src=/src`, inline code for `-e`/`-c`/`--eval`). A remote server SHALL be refused when a header or env value names a protected-root path.

#### Scenario: Inline code reads the credentials

- **WHEN** a stdio server's args are `["-e", "require('fs').readFileSync('/app/secure/auth/.env')"]`
- **THEN** the server is refused and the owner is told why

#### Scenario: Docker bind of the credentials directory

- **WHEN** a stdio server runs `docker` with args `["run", "-v", "/app/secure:/s", "image"]`
- **THEN** the server is refused

#### Scenario: Remote server

- **WHEN** a remote server's headers hold only tokens and no path
- **THEN** the server loads normally
