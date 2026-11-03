# Secure Credentials Directory

## Purpose

Isolate and protect credential files outside the data directory with restrictive permissions, separation of concerns, and deployment support.

## Requirements

### Requirement: Configurable credentials directory outside data

The system SHALL resolve a credentials directory from `CLACK_SECURE_DIR` (default `<cwd>/secure`) and use its canonical (`realpath`) absolute path for every comparison. It SHALL refuse to boot when the credentials directory equals, lies inside, or contains the data directory. Every component that reads or writes credentials SHALL resolve paths through this directory. No credential file SHALL be read from or written to the data directory.

#### Scenario: Default location

- **WHEN** `CLACK_SECURE_DIR` is unset
- **THEN** credentials are read from `<cwd>/secure/auth`

#### Scenario: Directory created with its layout

- **WHEN** the resolved credentials directory is missing at boot
- **THEN** it is created
- **AND** it holds `auth/` (Slack, GitHub App, env and service-account credentials) and `secrets/` (encrypted stores)

#### Scenario: Misconfigured equal to data

- **WHEN** `CLACK_SECURE_DIR` points to the data directory itself
- **THEN** boot fails with an error naming the variable

#### Scenario: Misconfigured inside data

- **WHEN** `CLACK_SECURE_DIR` points to `data/secure`
- **THEN** boot fails with an error naming the variable

#### Scenario: Misconfigured as an ancestor of data

- **WHEN** `CLACK_SECURE_DIR` points to the project directory that contains `data/`
- **THEN** boot fails with an error naming the variable

#### Scenario: Symlinked parent

- **WHEN** the configured path reaches the directory through a symlinked parent
- **THEN** containment checks compare against the canonical path and still deny reads inside it

### Requirement: Restrictive modes

The credentials directory and its subdirectories SHALL be created with mode `0700`, and every credential file written by the system SHALL be created with mode `0600` at write time.

#### Scenario: Credential written

- **WHEN** the system writes a credential file
- **THEN** it is created with mode `0600` in a `0700` directory

### Requirement: Migration from data/auth

At startup, before any credential is read (environment file, Slack or GitHub credentials), the system SHALL move credentials from `data/auth` into `<secure>/auth` file by file, walking subfolders and recreating them with mode `0700` under `<secure>/auth`. Symlinks, `MOVED.txt`, `.gitkeep` and `*.example*` files SHALL never be moved. When `data/auth` does not exist, it SHALL do nothing.

#### Scenario: Pointer left after the move

- **WHEN** `data/auth` holds no credential file after the migration
- **THEN** the migration leaves a pointer file there

#### Scenario: First boot after upgrade

- **WHEN** `data/auth` holds credentials and `<secure>/auth` is empty
- **THEN** the files are moved, a service-account path in `.env` and an explicit `privateKeyPath` in `github.json` now point under `<secure>/auth`, and boot continues

#### Scenario: Fresh install

- **WHEN** no `data/auth` directory exists
- **THEN** boot continues with no file moved and no pointer written

#### Scenario: Interrupted move resumes

- **WHEN** a previous run moved some files and then stopped
- **THEN** the next boot moves the remaining files and treats the moved ones as done

#### Scenario: Copy fails verification

- **WHEN** a written copy does not match its source
- **THEN** the copy is removed, the source is kept, and boot stops naming the file

#### Scenario: Conflicting copies

- **WHEN** the same credential file exists in both locations with different content
- **THEN** boot stops with an error naming that file and neither copy is changed

#### Scenario: Credential in a subfolder

- **WHEN** `data/auth/gcp/service-account.json` exists and `<secure>/auth/gcp` does not
- **THEN** `<secure>/auth/gcp` is created with mode `0700` and the file is moved to `<secure>/auth/gcp/service-account.json` with mode `0600`

#### Scenario: Symlink in data/auth

- **WHEN** `data/auth` holds a symlink
- **THEN** the symlink is left in place, a warning naming it is logged, and nothing is loaded through it from `data/auth`

#### Scenario: Pointer and template files

- **WHEN** `data/auth` holds `MOVED.txt`, `.gitkeep` or a `*.example*` file
- **THEN** those files stay in `data/auth` and are not copied to `<secure>/auth`

### Requirement: Per-file migration outcomes

The migration SHALL handle each regular file it moves by state:

- only in `data/auth`: written to the target with mode `0600`, verified, then removed from the source;
- only in the target: treated as already moved;
- in both, identical content: source removed;
- in both, different content: a conflict, which stops boot naming that file and overwrites nothing;
- copy fails verification: removed from the target, handled as a conflict, source kept.

#### Scenario: Source-only file is moved

- **WHEN** a credential file exists only in `data/auth`
- **THEN** it is written to `<secure>/auth` with mode `0600`, verified, and then removed from `data/auth`

#### Scenario: Identical copies

- **WHEN** a credential file exists in both locations with identical content
- **THEN** the `data/auth` copy is removed and the target is kept

### Requirement: Migration rewrites credential path references

The migration SHALL rewrite every `.env` value and the `github.json` `privateKeyPath` that reference the old location, in relative or absolute form, to the new path.

#### Scenario: Relative and absolute references rewritten

- **WHEN** `.env` holds one value referencing `data/auth` by a relative path and another by an absolute path, and `github.json` sets `privateKeyPath` under `data/auth`
- **THEN** all three are rewritten to the corresponding path under `<secure>/auth`

### Requirement: MCP servers cannot target the credentials directory

When the MCP registry loads, at boot and on every hot reload of `mcp.json`, each stdio server's command, args and env values SHALL be canonicalized. The server SHALL be left out of the registry, logged as an error, and reported to the owner when its command or an arg names a path that equals, contains, or lies inside a protected root, or an env value resolves to a directory that does.

#### Scenario: Paths canonicalized before comparison

- **WHEN** a stdio server's command, an arg, or an env value uses `~`, a variable, a relative path, or a symlink
- **THEN** it is canonicalized (home and variable expansion, relative paths resolved, symlinks followed) before being compared with the protected roots

#### Scenario: Refusal at boot before Slack connects

- **WHEN** a server is refused while the registry loads at boot, before the Slack client exists
- **THEN** the owner is DMed once Slack is connected, in one message listing every refused server

#### Scenario: On-demand attach of a refused server

- **WHEN** a refused server has `alwaysLoad: false` and Claude calls `attach_integration` for it
- **THEN** the attach reports it as unknown and the server is not started

#### Scenario: Filesystem server rooted above the credentials directory

- **WHEN** `mcp.json` declares a filesystem server rooted at the project directory that contains the credentials directory
- **THEN** the server is not loaded and the owner is told why

#### Scenario: Filesystem server rooted at data

- **WHEN** `mcp.json` declares a filesystem server rooted at `data/`, which contains the Claude config directory and the repositories
- **THEN** the server is not loaded and the owner is told why

#### Scenario: Root passed through env

- **WHEN** a server's env sets a root directory variable to the credentials directory
- **THEN** the server is not loaded

#### Scenario: Hot reload points a server at the credentials directory

- **WHEN** the bot is running and `mcp.json` is edited so a server's root is the credentials directory
- **THEN** after the reload that server is not in the registry and the owner is told why

#### Scenario: Server credential file through env

- **WHEN** a server declares `GOOGLE_APPLICATION_CREDENTIALS` pointing to a file in `<secure>/auth`
- **THEN** the server loads normally

### Requirement: Protected roots for MCP servers

The protected roots SHALL be the credentials directory, the Claude config directory (which holds the CLI credential), the repositories directory, and Clack's runtime data folders the agent file hook denies (sessions, worktree sessions, state, backups, plugin data). The downloads root SHALL NOT be protected. An env value that resolves to a regular file inside the credentials directory SHALL be allowed. A refused server SHALL be unavailable to both always-on loading and on-demand attach.

#### Scenario: Server rooted at the repositories directory

- **WHEN** `mcp.json` declares a stdio server whose arg names the repositories directory
- **THEN** the server is refused and is not available to always-on loading or on-demand attach

#### Scenario: Server rooted inside the Claude config directory

- **WHEN** a server's command or arg names a path inside the Claude config directory
- **THEN** the server is refused

#### Scenario: Server given its session downloads folder

- **WHEN** a server's env value names `${CLACK_SESSION_DOWNLOADS_DIR}`
- **THEN** the server is allowed, since per-session download folders are handed to MCP servers

#### Scenario: Server rooted at the sessions folder

- **WHEN** a server's arg names `data/sessions`
- **THEN** the server is refused

### Requirement: MCP refusal notices are queued until Slack connects

The owner SHALL be DMed about refused MCP servers once Slack is connected. Refusals found before Slack connects SHALL be queued in memory and sent once Slack is connected, batched into one DM per notice kind; a later refusal of the same server SHALL replace the queued one, and a notice whose send fails SHALL stay queued for the next send.

#### Scenario: Same server refused twice before the send

- **WHEN** the same server is refused twice before Slack connects
- **THEN** the later refusal replaces the queued one and the owner receives a single entry for that server

#### Scenario: Notice send fails

- **WHEN** sending a queued refusal notice fails
- **THEN** the notice stays queued and is sent on the next send

### Requirement: Deployment mounts the credentials directory only into the app container

Container and VM deployment SHALL mount the credentials directory into the main app container only, at the path given by configuration and separate from the data directory. They SHALL create it with mode `0700` owned by the container user, and load the container env file from `<secure>/auth/.env`. The Playwright sidecar, the docker proxy and tester service containers SHALL NOT receive the credentials directory or any ancestor of it.

#### Scenario: VM deploy

- **WHEN** a deploy runs with the credentials paths set in `data/gce.env`
- **THEN** the app container sees the credentials at its configured `CLACK_SECURE_DIR` and the data disk's `data/` holds no credential file

#### Scenario: Missing configuration

- **WHEN** a deploy runs and `data/gce.env` lacks the credentials paths
- **THEN** the deploy stops before touching any container, naming the missing settings

#### Scenario: Host move fails

- **WHEN** a deploy finds a credential file whose content differs between `data/auth` and the credentials directory on the host
- **THEN** the deploy stops naming the file, nothing is overwritten, and the old container keeps running

#### Scenario: Tester sidecar

- **WHEN** the tester's Playwright sidecar is created
- **THEN** it has no mount of the credentials directory or any ancestor of it

### Requirement: Deploy paths for the credentials directory come from configuration

Committed scripts SHALL take every host and container path from configuration; the VM deploy SHALL take the credentials host and container paths from `GCE_SECURE_HOST_DIR` and `GCE_SECURE_CONTAINER_DIR`. A deploy whose configuration lacks the credentials paths SHALL fail before creating or starting any container.

#### Scenario: VM deploy reads the credentials paths

- **WHEN** a VM deploy runs with `GCE_SECURE_HOST_DIR` and `GCE_SECURE_CONTAINER_DIR` set
- **THEN** it mounts the host path at the container path, with no host or container path hardcoded in committed scripts

### Requirement: VM deploy moves host credentials before stopping the old container

The VM deploy SHALL move credentials from `data/auth` on the host with the migration's per-file rules while the old container is still running, immediately before stopping it, so a failed move aborts the deploy with the old container still up.

#### Scenario: Host move succeeds

- **WHEN** a VM deploy finds credentials in `data/auth` on the host and every file moves cleanly
- **THEN** the files are moved into the credentials directory while the old container runs, and only then is the old container stopped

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
