# Agent Sandbox

## Purpose

Provide file-system and process sandboxing for Agent SDK runs to prevent unintended access to credentials and configuration files.

## Requirements

### Requirement: Agent file tools cannot reach credentials

The single wrapper through which every Agent SDK run starts SHALL install, for every run, an in-process `PreToolUse` hook covering the built-in file tools `Read`, `Glob`, `Grep`, `Write`, `Edit`, `NotebookEdit` and `NotebookRead`. The hook SHALL deny the call when the path lies inside the credentials directory or the Claude config directory, lies under `/proc` or `/dev/fd`, or is a `.git/config` file.

#### Scenario: Path resolution

- **WHEN** the hook judges a path argument
- **THEN** it resolves the path against the run's cwd and follows symlinks, judging a not-yet-existing path by its nearest existing ancestor
- **AND** containment is path-segment aware

#### Scenario: Every enabled built-in is accounted for

- **WHEN** any run site enables a built-in tool
- **THEN** that tool is either covered by this hook or known not to access files

#### Scenario: Query run reads a repository file

- **WHEN** a query run reads `my-repo/src/index.ts`
- **THEN** the call is allowed

#### Scenario: Query run reads a credential

- **WHEN** a query run reads `<secure>/auth/.env` by absolute or relative path
- **THEN** the call is denied

#### Scenario: Write a new file in the credentials directory

- **WHEN** a run calls `Write` to create `<secure>/auth/newfile`, which does not exist yet
- **THEN** the call is denied

#### Scenario: Edit a credential

- **WHEN** a worker run calls `Edit` on a file inside `<secure>/auth`
- **THEN** the call is denied

#### Scenario: CLI credential in the Claude config directory

- **WHEN** a run reads a file inside the Claude config directory
- **THEN** the call is denied

#### Scenario: Run reads its own oversized tool result

- **WHEN** a tool result is too large and the CLI spills it to `<config>/projects/<cwd>/<sdkSessionId>/tool-results/<file>.txt`
- **AND** the same run reads or greps that file
- **THEN** the call is allowed

#### Scenario: Run reads another session's tool result

- **WHEN** a run reads a file under another session's `tool-results` folder in the Claude config directory
- **THEN** the call is denied

#### Scenario: Symlink to the credentials directory

- **WHEN** a repository contains a symlink into the credentials directory and the run reads it
- **THEN** the call is denied

#### Scenario: Sibling directory with a similar name

- **WHEN** a run reads a file in a directory named `secure-backup` next to the credentials directory
- **THEN** the call is allowed

#### Scenario: Remote config with a token

- **WHEN** a run reads `my-repo/.git/config`
- **THEN** the call is denied

#### Scenario: Search inside a git directory

- **WHEN** a run calls `Grep` with path `my-repo/.git`
- **THEN** the call is denied

#### Scenario: Run that omits env and hooks

- **WHEN** a code path starts an agent run without passing `env` or `hooks`
- **THEN** the run still gets the constructed environment and the credential hook

#### Scenario: Search from the filesystem root

- **WHEN** a run calls `Grep` with path `/`
- **THEN** the call is denied

#### Scenario: Local file URL

- **WHEN** a run calls `WebFetch` with a `file:` URL naming any path, inside the credentials directory or not
- **THEN** the call is denied

### Requirement: Glob and Grep search roots are checked

`Glob` and `Grep` SHALL also be denied when their search root contains one of the directories the file-tool hook denies, or when their path, glob or pattern argument targets a `.git` directory.

#### Scenario: Glob pattern targets a git directory

- **WHEN** a run calls `Glob` with a pattern that targets a `.git` directory inside a repository
- **THEN** the call is denied

#### Scenario: Search root contains the credentials directory

- **WHEN** a run calls `Grep` with a search root that contains the credentials directory
- **THEN** the call is denied

### Requirement: A run may read its own spilled tool results

As the one exception to the file-tool hook, `Read`, `Glob`, `Grep` and `NotebookRead` SHALL be allowed when the symlink-resolved path or search root lies inside `<transcript folder>/<sdkSessionId>/tool-results`, where the transcript folder and session id come from the hook input and the transcript file is named `<sdkSessionId>.jsonl`. Another session's tool results, the transcript itself and every write SHALL stay denied.

#### Scenario: Transcript stays denied

- **WHEN** a run reads its own `<sdkSessionId>.jsonl` transcript in the Claude config directory
- **THEN** the call is denied

#### Scenario: Write to own tool results stays denied

- **WHEN** a run calls `Write` on a path inside its own `tool-results` folder
- **THEN** the call is denied

### Requirement: Local file URLs are denied

`WebFetch` SHALL be denied outright for any `file:` URL, whatever path it names.

#### Scenario: File URL to a repository file

- **WHEN** a run calls `WebFetch` with a `file:` URL naming a file inside a repository
- **THEN** the call is denied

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

### Requirement: Worker bash guard denies credential access

The worker bash guard SHALL deny commands that reference the credentials directory, the Claude config directory or Clack's data directory outside the paths file tools may reach, by absolute, `~`, `$HOME` or relative path; any `/proc/<…>/(environ|cmdline|root|cwd|fd|mem)` or `/dev/fd`; or `.git/config`. It SHALL deny environment dumps (`env`, `printenv`, `set`, `declare -p`, `export -p`) as a command head, however written or wrapped.

#### Scenario: Disguised environment dump

- **WHEN** a worker run executes an environment dump that is quoted, escaped, given by path, or wrapped by `command`, `builtin`, `exec`, `nohup`, `xargs` or `sudo`
- **THEN** the command is denied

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

### Requirement: Constructed agent environment

Every Agent SDK run (set by the same wrapper, whatever the caller passes) SHALL receive an environment built from an explicit allowlist, plus mode-specific non-credential additions. Every MCP server the system spawns directly (for diagnosis, or to list its tools at boot) SHALL receive the same allowlist without the Claude CLI credential, plus its declared `env`. No other process environment value SHALL be passed.

#### Scenario: Allowlist contents

- **WHEN** an agent run's environment is built
- **THEN** the allowlist is `PATH`, `HOME`, `LANG`, `TZ`, `TMPDIR`, `NODE_OPTIONS`, `CLAUDE_CONFIG_DIR`, the Claude CLI credential variable, `ENABLE_TOOL_SEARCH` and `CLAUDE_CODE_MCP_ALLOWLIST_ENV=1`

#### Scenario: MCP token absent from the agent environment

- **WHEN** the credentials `.env` defines `SENTRY_ACCESS_TOKEN` and a query run starts
- **THEN** the CLI environment does not contain it
- **AND** the stdio server whose declared `env` maps it still receives it

#### Scenario: Remote server header

- **WHEN** a remote MCP server declares an `Authorization` header from the credentials `.env`
- **THEN** the server receives the header and the CLI environment holds no other credential
- **AND** external MCP servers receive credentials only through their declared `env` or `headers`

#### Scenario: Diagnosing a failing server

- **WHEN** the boot check spawns a failing stdio server to diagnose it
- **THEN** the spawned process has only the allowlisted variables, without the Claude CLI credential, and that server's declared `env`

#### Scenario: Boot listing of a stdio server

- **WHEN** the boot check lists a stdio server's tools under the allowlist and the server fails to list them
- **THEN** the boot continues, a warning is logged, and the owner is DMed once Slack is connected

### Requirement: Agent file tools cannot reach Clack's runtime data

The credential hook SHALL also deny every file tool on paths inside Clack's data directory, except: `repositories/` and `default_configuration/` (read only), the run's own worktree, the run's own session download folder, the run's own private download folder, and paths a run site explicitly allows. The same symlink resolution, segment-aware containment and search-root rules apply.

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

#### Scenario: Query run reads the Slack file cache

- **WHEN** a query run reads `data/cache/files/<fileId>.pdf`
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

### Requirement: Private download folders belong to one private conversation
A run SHALL read and write `data/downloads/private+<userId>+<sessionId>/` only when it is `<userId>`'s private conversation of session `<sessionId>`. Shared-conversation runs, other users' runs (private ones included), other sessions' runs, worker, tester and investigation runs SHALL be denied it, by path and by search root. A private-conversation run SHALL write into its private folder, not into the shared session folder; it SHALL still read the shared session folder.

#### Scenario: Owner's private turn
- **WHEN** Alice's private-conversation run in session S reads a PDF in `private+<Alice>+S/`
- **THEN** the call is allowed

#### Scenario: Shared turn in the same thread
- **WHEN** Bob's turn in session S, running in the shared conversation, reads a file in `private+<Alice>+S/`
- **THEN** the call is denied

#### Scenario: Another user's private turn
- **WHEN** Bob's own private-conversation run in session S reads a file in `private+<Alice>+S/`
- **THEN** the call is denied

#### Scenario: Another user's private turn searches
- **WHEN** Bob's private-conversation run in session S globs with a root of `private+<Alice>+S/`, or of the downloads root
- **THEN** the call is denied

#### Scenario: Shared turn globs its downloads
- **WHEN** a shared-conversation run of session S globs its session downloads folder
- **THEN** no file from any private folder is matched

#### Scenario: Owner in another thread
- **WHEN** Alice's private-conversation run in session T reads a file in `private+<Alice>+S/`
- **THEN** the call is denied

#### Scenario: Private turn writes elsewhere
- **WHEN** Alice's private-conversation run writes a file into the shared session folder
- **THEN** the call is denied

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
