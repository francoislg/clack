## ADDED Requirements

### Requirement: Agent file tools cannot reach Clack's runtime data

The credential hook SHALL also deny every file tool on paths inside Clack's data directory, except: `repositories/` and `default_configuration/` (read only), the run's own worktree, the run's own session download folder, and paths a run site explicitly allows. The same symlink resolution, segment-aware containment and search-root rules apply.

#### Scenario: Query run reads another session

- **WHEN** a query run reads `../sessions/<id>/context.json` from its repositories cwd
- **THEN** the call is denied

#### Scenario: Query run reads state

- **WHEN** a query run greps `data/state` for a user id
- **THEN** the call is denied

#### Scenario: Run reads its own downloads

- **WHEN** a run reads a file in its own session's download folder
- **THEN** the call is allowed

#### Scenario: Run reads another session's downloads

- **WHEN** a run reads a file in another session's download folder
- **THEN** the call is denied

#### Scenario: Search root containing the data directory

- **WHEN** a run calls `Glob` with a root that contains the data directory
- **THEN** the call is denied

#### Scenario: Migration run allowed its targets

- **WHEN** a Claude-powered migration run edits the config files its run site allows
- **THEN** the call is allowed, and a path outside its allowance is denied

### Requirement: Worker writes stay inside the worktree

In worker and tester runs, `Write`, `Edit` and `NotebookEdit` SHALL be allowed only inside the run's worktree, its own session download folder and the system temp directory, judged after symlink resolution.

#### Scenario: Worker edits a repo file

- **WHEN** a worker run edits `src/app.ts` in its worktree
- **THEN** the call is allowed

#### Scenario: Worker writes the MCP registry

- **WHEN** a worker run writes `../../../mcp.json` from its worktree
- **THEN** the call is denied

#### Scenario: Symlink out of the worktree

- **WHEN** a committed symlink in the worktree points at `data/state` and the worker writes through it
- **THEN** the call is denied

### Requirement: Bash runs without the Claude CLI credential

Every `Bash` command an agent run executes SHALL start with the Claude CLI credential variables removed from its environment.

#### Scenario: Worker echoes the credential variable

- **WHEN** a worker run executes `echo $CLAUDE_CODE_OAUTH_TOKEN`
- **THEN** the output is empty

## MODIFIED Requirements

### Requirement: Worker bash guard denies credential access

The worker bash guard SHALL deny commands that reference the credentials directory, the Claude config directory or Clack's data directory outside the paths file tools may reach, by absolute, `~`, `$HOME` or relative path; any `/proc/<…>/(environ|cmdline|root|cwd|fd|mem)` or `/dev/fd`; or `.git/config`. It SHALL deny environment dumps (`env`, `printenv`, `set`, `declare -p`, `export -p`) as a command head, also when quoted, escaped, given by path or wrapped by `command`, `builtin`, `exec`, `nohup`, `xargs` or `sudo`.

#### Scenario: Guard documented as defense in depth

- **WHEN** the worker bash guard is documented
- **THEN** it is described as defense in depth that does not withstand deliberate obfuscation, interpreters building paths at runtime, or hardlinks, with the file hook, the stripped environment and the token-free git config as the boundaries

#### Scenario: Worker prints the environment

- **WHEN** a worker run executes `printenv`
- **THEN** the command is denied

#### Scenario: Wrapped environment dump

- **WHEN** a worker run executes `command env` or `\env`
- **THEN** the command is denied

#### Scenario: Worker reads the credentials directory

- **WHEN** a worker run executes `cat <secure>/auth/.env` with the absolute path
- **THEN** the command is denied

#### Scenario: Relative path to the credentials directory

- **WHEN** a worker run executes `cat ../../../../secure/auth/.env` from its worktree, resolving into the credentials directory
- **THEN** the command is denied

#### Scenario: Worker reads another process's environment

- **WHEN** a worker run executes `cat /proc/1/environ` or `cat /proc/$PPID/environ`
- **THEN** the command is denied

#### Scenario: Worker reads sessions

- **WHEN** a worker run executes `ls ../../../sessions`
- **THEN** the command is denied

#### Scenario: Worker reads its remote config

- **WHEN** a worker run executes `cat .git/config`
- **THEN** the command is denied
