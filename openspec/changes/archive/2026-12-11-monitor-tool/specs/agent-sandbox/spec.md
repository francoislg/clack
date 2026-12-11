## MODIFIED Requirements

### Requirement: Explicit built-in tool list

Every Agent SDK run SHALL pass an explicit list of built-in tools. Before the run starts, the wrapper SHALL reject the run when the list names a built-in tool that the credential hook neither inspects nor lists as known not to access files, or when it enables `Bash` or `Monitor` without the worker bash guard among the run's `PreToolUse` hooks.

#### Scenario: Unknown built-in tool

- **WHEN** a run site enables a built-in tool that is neither guarded by the credential hook nor listed as file-free
- **THEN** the run is rejected before it starts, naming the tool

#### Scenario: Bash without the worker bash guard

- **WHEN** a run enables `Bash` and its `PreToolUse` hooks do not include the worker bash guard
- **THEN** the run is rejected before it starts

#### Scenario: Monitor without the worker bash guard

- **WHEN** a run enables `Monitor` and its `PreToolUse` hooks do not include the worker bash guard
- **THEN** the run is rejected before it starts

#### Scenario: Worker run with Bash

- **WHEN** a worker run enables `Bash` with the worker bash guard installed
- **THEN** the run starts with both the credential hook and the worker bash guard

## ADDED Requirements

### Requirement: Monitor commands are judged like Bash commands

The worker bash guard SHALL judge the `command` of every `Monitor` call by the same rules as a `Bash` command, and deny it in the same cases.

#### Scenario: Monitor reads the credentials directory

- **WHEN** a worker run calls `Monitor` with command `tail -f <secure>/auth/.env`
- **THEN** the call is denied

#### Scenario: Monitor dumps the environment

- **WHEN** a worker run calls `Monitor` with command `printenv`
- **THEN** the call is denied

#### Scenario: Monitor watches a test run

- **WHEN** a worker run calls `Monitor` with command `npm test 2>&1 | grep --line-buffered -E "FAIL|passed"`
- **THEN** the call is allowed

### Requirement: Monitor commands run without the Claude CLI credential

Every `Monitor` command an agent run executes SHALL start with the Claude CLI credential variables removed from its environment.

#### Scenario: Monitor echoes the credential variable

- **WHEN** a worker run calls `Monitor` with command `echo $CLAUDE_CODE_OAUTH_TOKEN`
- **THEN** the event it emits is empty

### Requirement: Monitor WebSocket mode is denied

A `Monitor` call that opens a WebSocket (its `ws` input) instead of running a command SHALL be denied in every run where `Monitor` is enabled.

#### Scenario: Monitor opens a WebSocket

- **WHEN** a worker run calls `Monitor` with a `ws` URL
- **THEN** the call is denied
