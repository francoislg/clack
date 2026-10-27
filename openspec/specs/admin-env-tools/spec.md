# admin-env-tools Specification

## Purpose
Secure environment variable management tools that allow admins to set, delete, and list env var keys without ever exposing secret values.

## Requirements

### Requirement: admin_set_env Tool

The system SHALL provide an `admin_set_env` tool that creates, updates, or deletes a single environment variable in `<secure>/auth/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below).

#### Scenario: Set a new env var
- **WHEN** Claude calls `admin_set_env` with `key` and a non-empty `value`
- **AND** the key does not exist in `.env`
- **THEN** the tool appends `KEY=value` to the file
- **AND** returns confirmation that the key was added

#### Scenario: Update an existing env var
- **WHEN** Claude calls `admin_set_env` with `key` and a non-empty `value`
- **AND** the key already exists in `.env`
- **THEN** the tool replaces the existing line with the new value
- **AND** preserves all other lines, comments, and ordering
- **AND** returns confirmation that the key was updated

#### Scenario: Delete an env var by setting empty value
- **WHEN** Claude calls `admin_set_env` with `key` and an empty or omitted `value`
- **AND** the key exists in `.env`
- **THEN** the tool removes the line for that key
- **AND** returns confirmation that the key was deleted

#### Scenario: Delete non-existent key
- **WHEN** Claude calls `admin_set_env` with `key` and an empty or omitted `value`
- **AND** the key does not exist in `.env`
- **THEN** the tool returns a message indicating the key was not found (no error)

#### Scenario: Reject invalid key format
- **WHEN** Claude calls `admin_set_env` with a key that does not match `[A-Z][A-Z0-9_]*`
- **THEN** the tool returns an error indicating the key format is invalid

#### Scenario: Create .env file if missing
- **WHEN** Claude calls `admin_set_env` with a valid key and value
- **AND** `<secure>/auth/.env` does not exist
- **THEN** the tool creates the file and writes the key-value pair

#### Scenario: Value never returned
- **WHEN** `admin_set_env` completes (set, update, or delete)
- **THEN** the tool response MUST NOT include the value that was set
- **AND** MUST NOT include any other values from the `.env` file

### Requirement: admin_list_env Tool

The system SHALL provide an `admin_list_env` tool that returns the names of configured environment variables without their values.

#### Scenario: List configured keys
- **WHEN** Claude calls `admin_list_env`
- **THEN** the tool returns an array of key names from `<secure>/auth/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below)
- **AND** does NOT include values, only key names
- **AND** excludes comment lines and empty lines

#### Scenario: Empty or missing .env
- **WHEN** Claude calls `admin_list_env`
- **AND** `<secure>/auth/.env` does not exist or contains no key-value pairs
- **THEN** the tool returns an empty array

### Requirement: Tool Role Gating

The system SHALL gate env tools to users with the admin or owner role. The tools SHALL be registered on the core group `clack:admin` and be in a turn's tool list once that group is loaded.

#### Scenario: Admin can use env tools
- **WHEN** the tool server is built for a user with admin or owner role
- **THEN** `admin_set_env` and `admin_list_env` are registered on `clack:admin`
- **AND** they are in the turn's tool list once `clack:admin` is loaded: attached through `attach_integration("clack:admin")`, pre-attached, or resumed

#### Scenario: Non-admin cannot use env tools
- **WHEN** the tool server is built for a user with member or dev role
- **THEN** `admin_set_env` and `admin_list_env` are NOT registered

#### Scenario: Tools absent until the group loads
- **WHEN** an admin's turn has not loaded `clack:admin`
- **THEN** `admin_set_env` and `admin_list_env` are not in the turn's tool list
- **AND** after `attach_integration("clack:admin")` they are
