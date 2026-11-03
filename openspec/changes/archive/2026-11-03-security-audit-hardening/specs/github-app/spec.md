## MODIFIED Requirements

### Requirement: HTTPS Git URL Construction

The system SHALL store only token-free HTTPS remote URLs in any git config, and SHALL authenticate each git network operation it runs itself by passing a fresh installation token for that command only, never writing the token to disk.

#### Scenario: Construct authenticated clone URL

- **WHEN** a git clone or fetch operation is needed
- **THEN** the command authenticates with a fresh installation token supplied for that command
- **AND** the clone's `origin` URL is `https://github.com/{owner}/{repo}.git`

#### Scenario: Repository shorthand resolution

- **WHEN** a repository URL is configured as `owner/repo` shorthand
- **THEN** the system resolves it to `https://github.com/owner/repo.git`

#### Scenario: Full HTTPS URL support

- **WHEN** a repository URL is configured as `https://github.com/owner/repo.git`
- **THEN** the system extracts the owner/repo and strips any existing credentials from the URL

#### Scenario: Existing clone with a token in its remote

- **WHEN** the system starts and a clone or worktree's `origin` URL carries credentials
- **THEN** the URL is rewritten to its token-free form before any agent run starts

#### Scenario: Agent reads the remote

- **WHEN** a worker runs `git remote -v`
- **THEN** the output contains no token

## ADDED Requirements

### Requirement: Worker tokens scoped to the change

Installation tokens used for a change's worker operations SHALL be scoped to that change's repository and to the permissions its worker tools use, as one declared list. A token for core operations not tied to a change MAY use the installation's full scope.

#### Scenario: Push for a change

- **WHEN** `git_push` runs for a change on `acme/web`
- **THEN** the token it uses is valid for `acme/web` only

#### Scenario: Cache per scope

- **WHEN** two changes on different repositories run at once
- **THEN** each uses its own cached token scoped to its repository
