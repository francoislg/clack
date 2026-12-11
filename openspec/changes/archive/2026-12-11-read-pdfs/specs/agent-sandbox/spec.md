# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
