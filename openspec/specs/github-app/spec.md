# github-app Specification

## Purpose

GitHub App authentication for all git operations and GitHub API calls. Provides org-owned identity with fine-grained permissions and short-lived tokens.

## Requirements

### Requirement: GitHub App Credential Configuration

The system SHALL load GitHub App credentials from a dedicated auth file.

#### Scenario: GitHub auth file format
- **WHEN** `<secure>/auth/github.json` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below) is read
- **THEN** it contains `appId`, `installationId`, and `privateKeyPath` fields
- **AND** `appId` is a numeric string identifying the GitHub App
- **AND** `installationId` is a numeric string identifying the org installation
- **AND** `privateKeyPath` is a path to the PEM file (default: `<secure>/auth/github-app.pem`)

#### Scenario: Missing GitHub auth file
- **WHEN** `<secure>/auth/github.json` does not exist
- **THEN** the application exits with a clear error message
- **AND** the error explains how to create a GitHub App and generate the file

#### Scenario: Missing private key file
- **WHEN** `<secure>/auth/github.json` exists but the PEM file at `privateKeyPath` is not found
- **THEN** the application exits with a clear error message
- **AND** the error explains where to download the private key from GitHub App settings

#### Scenario: Example auth file provided
- **WHEN** a user sets up the project
- **THEN** `examples/auth/github.example.json` exists with placeholder values
- **AND** documents the expected format

### Requirement: Installation Token Generation

The system SHALL generate short-lived GitHub installation tokens from the App credentials.

#### Scenario: Generate installation token on demand
- **WHEN** a GitHub API call or git operation is needed
- **THEN** the system generates an installation token using the App ID, installation ID, and private key
- **AND** the token is valid for GitHub API and HTTPS git operations
- **AND** the token response includes the `permissions` object

#### Scenario: Token caching
- **WHEN** an installation token is generated
- **THEN** the system caches the token, permissions, and expiry in memory
- **AND** reuses the cached result for subsequent requests until it approaches expiry

#### Scenario: Token refresh before expiry
- **WHEN** the cached token is within 5 minutes of expiry
- **THEN** the system generates a new token before the next operation
- **AND** replaces the cached token and permissions

#### Scenario: Token generation failure
- **WHEN** token generation fails (invalid credentials, network error)
- **THEN** the system logs the error with details
- **AND** the operation that requested the token fails with a descriptive error

#### Scenario: Permissions accessible from token result
- **WHEN** `getInstallationToken()` is called
- **THEN** it returns an object with `token`, `permissions`, and `expiresAt`
- **AND** `permissions` is a `Record<string, string>` mapping permission names to access levels (e.g., `{ pull_requests: "read", contents: "write" }`)

### Requirement: Octokit Client Management

The system SHALL provide a configured Octokit client for GitHub API operations.

#### Scenario: Authenticated Octokit instance
- **WHEN** a GitHub API operation is needed
- **THEN** the system provides an Octokit client authenticated with the current installation token
- **AND** the client is configured for the GitHub.com API

#### Scenario: Startup validation
- **WHEN** the system starts
- **THEN** it validates the GitHub App credentials by generating a test token
- **AND** logs the authenticated App name and installation details
- **AND** exits with a clear error if validation fails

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

### Requirement: Worker tokens scoped to the change

Installation tokens used for a change's worker operations SHALL be scoped to that change's repository and to the permissions its worker tools use, as one declared list. A token for core operations not tied to a change MAY use the installation's full scope.

#### Scenario: Push for a change

- **WHEN** `git_push` runs for a change on `acme/web`
- **THEN** the token it uses is valid for `acme/web` only

#### Scenario: Cache per scope

- **WHEN** two changes on different repositories run at once
- **THEN** each uses its own cached token scoped to its repository
