# warm-session-pool Specification

## Purpose
Keeps a small pool of pre-spawned Claude Code CLI processes so a query turn that starts a fresh conversation skips the CLI's startup and initialize handshake.

## Requirements

### Requirement: Warm pool configuration

The system SHALL read the pool settings from `claudeCode.warmPool = { enabled, size }`, parsed fail-fast with zod: `enabled` defaults to `true` and `size` is an integer in [1, 3] defaulting to 2, and an absent block takes both defaults. When `enabled` is `false`, the system SHALL spawn no spare and every turn SHALL start its CLI as it does without the pool.

#### Scenario: Pool enabled by default

- **WHEN** `data/config.json` has no `claudeCode.warmPool` block
- **THEN** the pool is enabled with a size of 2

#### Scenario: Disabled pool spawns no spare

- **WHEN** `claudeCode.warmPool.enabled` is `false`
- **THEN** no spare CLI process is started at boot or after any turn
- **AND** every query turn spawns its own CLI process

#### Scenario: Invalid pool settings stop the config load

- **WHEN** `claudeCode.warmPool.size` is `0` or `4`
- **THEN** the config load fails with an error naming `claudeCode.warmPool.size`

### Requirement: Spare start options

A spare SHALL be started with every run option that is fixed for the life of the process: runtime, built-in tool list, skill plugins, system prompt, the agent sandbox (credential guard first among `PreToolUse` hooks and the allowlisted environment) and session persistence. A spare SHALL be started with no tool servers and no conversation to resume.

#### Scenario: Spare runs inside the agent sandbox

- **WHEN** the pool starts a spare
- **THEN** its options carry the credential guard as the first `PreToolUse` matcher and the allowlisted agent environment
- **AND** its options name no MCP server and no `resume` target

### Requirement: Claim-time options

A claim SHALL give the spare the turn's working directory, permission mode, model and session title, and, when the process environment carries a CLI login token, that token. A claimed run SHALL get the same values for these options as a cold run of the same turn.

#### Scenario: Claim carries the current login

- **WHEN** the CLI login token in the process environment changes after a spare was started
- **AND** a fresh turn claims that spare
- **THEN** the claim passes the current token
- **AND** the turn runs on that login

### Requirement: Spare key

Each spare SHALL carry a key derived from every option fixed when it was started: system prompt, skill plugin list, built-in tool list, permission mode and runtime. A turn SHALL claim only a spare whose key equals the key computed from that turn's own values for those options.

#### Scenario: Key mismatch spawns cold

- **WHEN** the pool holds a spare built from an owner-role system prompt
- **AND** a member's fresh DM turn starts, whose system prompt differs
- **THEN** the turn spawns its own CLI process
- **AND** the spare stays in the pool

### Requirement: Claim eligibility

A query turn SHALL claim a spare only when the pool is enabled, the turn is interactive (any trigger but scheduled, with a requester), the turn starts a fresh SDK conversation (no resume target and no fork), and a live spare with a matching key is available. Every other turn SHALL spawn its own CLI process. Scheduled turns, turns with no requester, worker-mode runs and `clackQuery` runs SHALL never claim a spare or start one.

#### Scenario: Scheduled turn neither claims nor seeds

- **WHEN** a cron job fires a fresh-conversation turn
- **THEN** the turn spawns its own CLI process
- **AND** the pool's spares are left unchanged and no spare is started for the job's key

#### Scenario: Fresh DM claims a spare

- **WHEN** the pool holds a live spare whose key matches
- **AND** a DM starts a new conversation
- **THEN** the turn runs on that spare without spawning a CLI process
- **AND** the spare is removed from the pool

#### Scenario: Thread follow-up spawns cold

- **WHEN** a reply in a thread resumes that thread's existing SDK conversation
- **THEN** the turn spawns its own CLI process with the resume target, whatever the pool holds

#### Scenario: Private conversation fork spawns cold

- **WHEN** a turn forks the shared conversation into the requester's private conversation
- **THEN** the turn spawns its own CLI process

### Requirement: Tool servers attached on claim

When a turn claims a spare, the system SHALL attach that turn's full session-start MCP server set (the clack and plugin tool servers plus any pre-loaded or resumed integrations) to the spare and wait for the attach to finish before sending the turn's first prompt. The turn's first model call SHALL see the same tool set a cold spawn of that turn would see.

#### Scenario: First model call sees the turn's tools

- **WHEN** a member's fresh DM turn claims a spare
- **THEN** the turn's member-tier clack tools are attached before the prompt is sent
- **AND** no tool hidden from a member at that turn is attached

#### Scenario: Attach failure falls back to a cold spawn

- **WHEN** attaching the turn's tool servers to a claimed spare fails
- **THEN** the system closes that spare
- **AND** runs the turn on a newly spawned CLI process with the same prompt
- **AND** logs a warning naming the failure

#### Scenario: Refused claim falls back to a cold spawn

- **WHEN** the spare refuses the claim or has died before the turn's prompt is sent
- **THEN** the system closes that spare
- **AND** runs the turn on a newly spawned CLI process with the same prompt

### Requirement: Refill after claim

After a spare is claimed, the system SHALL start a replacement spare with the claimed spare's key after a fixed delay, never more than `size` spares in total. After a cold fresh-conversation turn whose key no spare holds, the system SHALL start a spare with that turn's key after the same delay, replacing the least recently used spare when the pool is full.

#### Scenario: Claimed spare is replaced

- **WHEN** a turn claims the pool's only spare
- **THEN** a new spare with the same key is started after the refill delay

#### Scenario: Newest key replaces the oldest

- **WHEN** the pool is full with a spare keyed for the owner role
- **AND** a member's fresh DM turn spawns cold
- **THEN** the owner-role spare is closed
- **AND** a spare keyed for the member's system prompt is started

### Requirement: Spare discard

The system SHALL close every spare on soft restart and on shutdown, since the options fixed at prewarm may have changed. A discarded spare SHALL never be claimed. A spare whose process has died SHALL be found at claim time and handled as a refused claim.

#### Scenario: Soft restart drops spares

- **WHEN** a soft restart runs
- **THEN** every spare process is closed during the restart
- **AND** the next fresh-conversation turn spawns cold and refills the pool with the reloaded options

#### Scenario: Dead spare falls back at claim

- **WHEN** a spare's process has exited while parked
- **AND** a fresh turn with its key claims it
- **THEN** the turn runs on a newly spawned CLI process

#### Scenario: Shutdown leaves no spare running

- **WHEN** the process shuts down
- **THEN** every spare process is closed

### Requirement: Claim logging

The system SHALL log, for every fresh-conversation query turn while the pool is enabled, whether the turn claimed a spare or spawned cold and, when cold, the reason (no spare, key mismatch, claim refused, attach failure).

#### Scenario: Cold turn logs its reason

- **WHEN** a fresh DM turn finds only a spare with a different key
- **THEN** a log line records a cold start with the reason "key mismatch"
