## ADDED Requirements

### Requirement: git_fetch Tool

Worker runs that implement changes SHALL have a `git_fetch` tool that fetches one or more refs from `origin` into the worktree with core's authentication, taking an optional list of refs (default: the repository's default branch and the current branch). It SHALL return the fetched refs and their new heads, or a structured error, and never throw.

#### Scenario: Fetch the base branch before a rebase

- **WHEN** a worker calls `git_fetch` with `["main"]`
- **THEN** `origin/main` is updated in the worktree and the result names its new head

#### Scenario: Unknown ref

- **WHEN** a worker calls `git_fetch` with a ref that does not exist on `origin`
- **THEN** the result is an error naming the ref, and other requested refs are still fetched

#### Scenario: Raw fetch from Bash

- **WHEN** a worker runs `git fetch origin main` in Bash on a private repository
- **THEN** the fetch fails for lack of credentials, and the worker prompt and shipped skills direct it to `git_fetch`
