## MODIFIED Requirements

### Requirement: Docker Setup Script
The system SHALL provide an interactive setup script that configures credentials required for Docker deployment.

#### Scenario: Script creates auth directory structure
- **WHEN** `scripts/docker-setup.sh` is executed
- **THEN** the script creates `<secure>/auth/` directory, in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below), if it doesn't exist

#### Scenario: Missing config file
- **WHEN** `data/config.json` does not exist
- **THEN** the script offers to copy from `data/config.example.json`
- **AND** opens the file in `$EDITOR` for customization

#### Scenario: GitHub App credentials configuration
- **WHEN** no `<secure>/auth/github.json` exists
- **THEN** the script prompts for GitHub App ID, Installation ID, and private key path
- **AND** copies the private key to `<secure>/auth/github-app.pem`
- **AND** sets correct permissions (600 for private key)
- **AND** saves credentials to `<secure>/auth/github.json`

#### Scenario: GitHub App instructions displayed
- **WHEN** GitHub App credentials are not yet configured
- **THEN** the script displays instructions for creating a GitHub App
- **AND** lists the required permissions: `contents: read & write`, `pull_requests: read & write`, `metadata: read`
- **AND** explains how to install the app on the target organization
- **AND** explains where to find the App ID and Installation ID

#### Scenario: Slack credentials configuration
- **WHEN** no `<secure>/auth/slack.json` exists
- **THEN** the script prompts for bot token, app token, and signing secret
- **AND** validates token formats (xoxb-* for bot, xapp-* for app)
- **AND** saves credentials to `<secure>/auth/slack.json`

#### Scenario: API key configuration
- **WHEN** no `ANTHROPIC_API_KEY` is configured in `<secure>/auth/.env`
- **THEN** the script prompts for the API key
- **AND** saves it to `<secure>/auth/.env`

#### Scenario: Credential validation
- **WHEN** setup completes
- **THEN** the script validates GitHub App credentials exist and private key is present
- **AND** validates Slack tokens match expected formats
- **AND** validates Claude authentication is configured
- **AND** validates `data/config.json` exists and is readable

#### Scenario: Docker command output
- **WHEN** all validations pass
- **THEN** the script outputs the complete `docker build` and `docker run` commands

### Requirement: Dockerfile
The system SHALL provide a Dockerfile that builds a production-ready container image.

#### Scenario: Multi-stage build
- **WHEN** Docker image is built
- **THEN** TypeScript compilation occurs in a builder stage
- **AND** only production artifacts are copied to the final image

#### Scenario: Required system dependencies
- **WHEN** Docker image is built
- **THEN** the image includes git and the `github-mcp-server` binary
- **AND** those dependencies are provided by the `clack:tools` base image the production stage builds `FROM`, not installed in the application Dockerfile

#### Scenario: Non-root user
- **WHEN** container runs
- **THEN** the application runs as a non-root user named "clack"

#### Scenario: Volume mount points
- **WHEN** container runs
- **THEN** `/app/data/config.json` is mountable for configuration
- **AND** the credentials directory is mounted separately from `/app/data` at the container path given by `CLACK_SECURE_DIR`
- **AND** `/app/data/repositories/` is mountable for persistence

### Requirement: Auth Directory Structure
The system SHALL use a dedicated auth directory for all credentials.

#### Scenario: Auth directory gitignored
- **WHEN** credentials are stored in `<secure>/auth/` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below)
- **THEN** the contents are excluded from git via `.gitignore`
- **AND** example files are preserved for reference

#### Scenario: GitHub App credentials location
- **WHEN** Docker container runs
- **THEN** GitHub App config is loaded from `<secure>/auth/github.json`
- **AND** the private key is loaded from the path specified in the config

#### Scenario: Slack credentials location
- **WHEN** Docker container runs
- **THEN** Slack tokens are loaded from `<secure>/auth/slack.json`

#### Scenario: Environment file location
- **WHEN** Docker container runs
- **THEN** Claude authentication is loaded from `<secure>/auth/.env`
- **AND** supports either `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`

### Requirement: Slack Credential Separation
The system SHALL load Slack credentials from a separate auth file.

#### Scenario: Slack auth file format
- **WHEN** `<secure>/auth/slack.json` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below) is read
- **THEN** it contains `botToken`, `appToken`, and `signingSecret` fields

#### Scenario: Config file without Slack secrets
- **WHEN** `data/config.json` is read
- **THEN** it does not contain Slack token fields
- **AND** it contains only non-sensitive configuration (reactions, repos, settings)

#### Scenario: Missing Slack auth file
- **WHEN** `<secure>/auth/slack.json` does not exist
- **THEN** the application exits with clear error message
- **AND** the error message explains how to create the file or run setup script

#### Scenario: Migration from old config format
- **WHEN** setup script detects Slack tokens in `data/config.json`
- **THEN** it offers to migrate them to `<secure>/auth/slack.json`
- **AND** removes tokens from `data/config.json` after successful migration

### Requirement: Docker Ignore
The system SHALL provide a `.dockerignore` file for build optimization.

#### Scenario: Exclude development files
- **WHEN** Docker image is built
- **THEN** `node_modules/`, `dist/`, `.git/`, and IDE files are excluded from context

#### Scenario: Exclude sensitive data
- **WHEN** Docker image is built
- **THEN** `data/config.json`, the credentials directory, and `data/repositories/` are excluded from context
