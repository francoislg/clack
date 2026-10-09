# Secure Credentials Directory

## Purpose

Isolate and protect credential files outside the data directory with restrictive permissions, separation of concerns, and deployment support.

## Requirements

### Requirement: Configurable credentials directory outside data

The system SHALL resolve a credentials directory from `CLACK_SECURE_DIR` (default `<cwd>/secure`), create it when missing, and use its canonical (`realpath`) absolute path for every comparison. It SHALL refuse to boot when the credentials directory equals, lies inside, or contains the data directory. It SHALL contain `auth/` (Slack, GitHub App, env and service-account credentials) and `secrets/` (encrypted stores). Every component that reads or writes credentials SHALL resolve paths through this directory. No credential file SHALL be read from or written to the data directory.

#### Scenario: Default location

- **WHEN** `CLACK_SECURE_DIR` is unset
- **THEN** credentials are read from `<cwd>/secure/auth`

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

At startup, before any credential is read (environment file, Slack or GitHub credentials), the system SHALL move credentials from `data/auth` into `<secure>/auth` file by file, walking subfolders and recreating them with mode `0700` under `<secure>/auth`. A symlink SHALL be left in place with a warning naming it, and no credential SHALL be loaded through it from `data/auth`. `MOVED.txt`, `.gitkeep` and `*.example*` files SHALL never be moved. Each other regular file is handled as follows:

- a file only in `data/auth` is written to the target with mode `0600`, verified, and then removed from the source;
- a file only in the target is treated as already moved;
- a file in both with identical content has its source removed;
- a file in both with different content is a conflict, which stops boot naming that file and overwrites nothing;
- a written copy that fails verification is removed from the target and handled as a conflict, keeping the source.

It SHALL rewrite every `.env` value and the `github.json` `privateKeyPath` that reference the old location, in relative or absolute form, to the new path. When `data/auth` does not exist, it SHALL do nothing. When `data/auth` holds no credential file afterwards, it SHALL leave a pointer file there.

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

### Requirement: MCP servers cannot target the credentials directory

When the MCP registry loads, at boot and on every hot reload of `mcp.json`, each stdio server's command, args and env values SHALL be canonicalized (home and variable expansion, relative paths resolved, symlinks followed). The server SHALL be left out of the registry, logged as an error, and reported to the owner, who is DMed once Slack is connected, when:

- its command or an arg names a path that equals, contains, or lies inside a protected root; or
- an env value resolves to a directory that does.

The protected roots SHALL be the credentials directory, the Claude config directory (which holds the CLI credential), and the repositories directory (whose `.git/config` files hold the GitHub token).

An env value that resolves to a regular file inside the credentials directory SHALL be allowed. A refused server SHALL be unavailable to both always-on loading and on-demand attach.

Refusals found before Slack connects SHALL be queued in memory and sent once Slack is connected, batched into one DM per notice kind; a later refusal of the same server SHALL replace the queued one, and a notice whose send fails SHALL stay queued for the next send.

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

### Requirement: Deployment mounts the credentials directory only into the app container

Container and VM deployment SHALL mount the credentials directory into the main app container only, at the path given by configuration and separate from the data directory. They SHALL create it with mode `0700` owned by the container user, and load the container env file from `<secure>/auth/.env`. The VM deploy SHALL take the host and container paths from `GCE_SECURE_HOST_DIR` and `GCE_SECURE_CONTAINER_DIR`, and SHALL move credentials from `data/auth` on the host with the migration's per-file rules while the old container is still running, immediately before stopping it, so a failed move aborts the deploy with the old container still up. The Playwright sidecar, the docker proxy and tester service containers SHALL NOT receive the credentials directory or any ancestor of it. A deploy whose configuration lacks the credentials paths SHALL fail before creating or starting any container. Committed scripts SHALL take every host and container path from configuration.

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
