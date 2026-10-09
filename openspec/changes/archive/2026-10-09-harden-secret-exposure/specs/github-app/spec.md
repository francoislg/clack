## MODIFIED Requirements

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
