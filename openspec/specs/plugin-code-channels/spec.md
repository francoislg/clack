# plugin-code-channels Specification

## Purpose
Gives plugins a read view of the open code channels, a check of one user's access to a channel, and a place to keep their own per-channel data, without importing bot core.

## Requirements

### Requirement: Plugins list and read open code channels

The SDK SHALL let a plugin list every open code channel and read one by channel id. Each channel SHALL carry its repository, branch, channel id, PR URL when known, whether it is private, its worker state, its owner (or `unknown`) and its helpers. An archived or unknown channel id SHALL read as none. With code channels disabled, the list SHALL be empty and every read SHALL be none.

#### Scenario: Two open channels and one archived

- **WHEN** a plugin lists code channels while two are open and one is archived
- **THEN** it gets the two open channels, each with its worker state, owner and helpers

#### Scenario: Archived channel read by id

- **WHEN** a plugin reads an archived channel's id
- **THEN** it gets none

#### Scenario: Code channels disabled

- **WHEN** code channels are disabled and a plugin lists them, or reads one by id
- **THEN** it gets an empty list, and none for the id

### Requirement: Plugins can ask for branch freshness

When a plugin asks for freshness, each listed channel SHALL also report how many commits its branch is behind and ahead of its repository's default branch, and whether its open PR has conflicts. These SHALL follow the same rules as the `list_code_channels` tool. A failed lookup SHALL make that channel's freshness unknown without failing the listing. Without the request, no GitHub lookup SHALL run.

#### Scenario: Freshness requested

- **WHEN** a plugin lists channels with freshness and one branch is 3 commits behind
- **THEN** that channel reports behind 3

#### Scenario: Freshness lookup fails for one channel

- **WHEN** a plugin lists channels with freshness and the GitHub lookup for one branch fails
- **THEN** that channel's freshness reads as unknown and every other channel is still listed

#### Scenario: Freshness not requested

- **WHEN** a plugin lists channels without asking for freshness
- **THEN** no GitHub lookup runs and no channel carries freshness

### Requirement: Plugins check a user's access to a channel

The SDK SHALL tell a plugin whether a user is a dev of an open code channel (dev+ with write access to its repository), one of its helpers, or neither. The rule SHALL be the one code channels already apply. An archived or unknown channel, and any channel while code channels are disabled, SHALL answer neither.

#### Scenario: Helper of the channel

- **WHEN** a plugin checks a member who is a helper of the channel
- **THEN** the answer is helper

#### Scenario: Dev below the write threshold

- **WHEN** a plugin checks a dev whose role is below the repository's write threshold and who is not a helper
- **THEN** the answer is neither

#### Scenario: Archived or unknown channel

- **WHEN** a plugin checks a dev's access to an archived channel, or to an id that is not a code channel
- **THEN** the answer is neither

#### Scenario: Access with code channels disabled

- **WHEN** code channels are disabled and a plugin checks a dev with write access
- **THEN** the answer is neither

### Requirement: Per-plugin channel data

The SDK SHALL let a plugin read and merge its own data on an open code channel, validated by a schema the plugin supplies. A plugin SHALL see only its own data. Data that fails the schema SHALL read as none and be logged. A merge on an archived or unknown channel, or while code channels are disabled, SHALL change nothing and report that. Archiving SHALL keep the data unchanged.

#### Scenario: Merge then read

- **WHEN** a plugin merges `{ optedOut: true }` on an open channel and reads it back
- **THEN** it gets `{ optedOut: true }`

#### Scenario: Another plugin's data

- **WHEN** plugin A has data on a channel and plugin B reads that channel's data
- **THEN** plugin B gets none

#### Scenario: Data no longer matches the schema

- **WHEN** a plugin reads data written under an older shape that its schema rejects
- **THEN** it gets none and a warning is logged

#### Scenario: Merge on an archived channel

- **WHEN** a plugin merges data on an archived channel
- **THEN** nothing is stored and the merge reports that the channel is not open

#### Scenario: Merge with code channels disabled

- **WHEN** code channels are disabled and a plugin merges data on a channel id
- **THEN** nothing is stored and the merge reports that the channel is not open

#### Scenario: Concurrent registry update

- **WHEN** a plugin merges data while a helper is being added to the same channel
- **THEN** both the helper and the plugin data are kept
