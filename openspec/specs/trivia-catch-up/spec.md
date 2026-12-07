# trivia-catch-up Specification

## Purpose

The trivia plugin's use of the cron-catch-up capability: its lock, reveal and question specs declare replay windows so core recovers fires missed while the process was down, and its question fire gate decides whether a missed question is still worth posting. Recovery follows the round's chronology (lock → reveal → question), fires a question only when players still get meaningful answering time, never backfills multi-day gaps, and tells the deployment owner when a quiz day is unrecoverable.

## Requirements

### Requirement: Missed Lock And Reveal Fire Unconditionally

A missed `:lock` or `:reveal` slot SHALL replay through the core pass with no trivia-specific guard (the lock and reveal prompts are self-guarding: locking is harmless when nothing is open, and the reveal's empty-batch branch silently skips when no question was posted) and SHALL NOT notify the owner.

#### Scenario: Missed lock fires on boot

- **WHEN** the process was down across a game's lock slot and boots before the reveal slot
- **THEN** the `:lock` job SHALL replay (locking answers late) and no owner DM SHALL be sent

#### Scenario: Missed reveal fires and self-skips when nothing was posted

- **WHEN** the process was down across both the question and reveal slots (nothing was posted that day)
- **AND** the `:reveal` job replays
- **THEN** the reveal run SHALL silently skip via its existing empty-batch branch (no error, no owner DM from the reveal step)

### Requirement: Missed Question Fires Only Inside The Recovery Window

The `:question` spec's fire gate SHALL allow a replay ONLY IF both recovery-window guards pass, computed with `cron-parser` in the game's timezone against the game's *deadline cron* (`lockCron` when the game has one, otherwise `revealCron`). The gate SHALL allow every fire that is not a replay.

#### Scenario: The two recovery-window guards

- **WHEN** the gate evaluates a question replay
- **THEN** guard **(a)** requires the next regular `questionCron` occurrence to be AFTER the next deadline occurrence (no natural fire will cover the current round)
- **AND** guard **(b)** requires `now + 2 hours` to be at or before the next deadline occurrence (players still have time to answer)

#### Scenario: Short outage recovers the day

- **WHEN** a game runs daily (question 10:00, lock 15:00), the process was down 09:50–10:30, and the replay is evaluated at 10:33
- **THEN** guard (a) passes (next question fire is tomorrow 10:00, after today's 15:00 lock) and guard (b) passes (12:33 ≤ 15:00)
- **AND** the gate SHALL allow the replay

#### Scenario: Too close to the deadline

- **WHEN** the same game's replay is evaluated at 14:33 (less than 2 hours before the 15:00 lock)
- **THEN** the gate SHALL decline it

#### Scenario: Next natural fire covers the day

- **WHEN** the process was down across yesterday's question slot and boots today at 08:00 (before today's 10:00 question fire)
- **THEN** guard (a) fails and the gate SHALL decline the replay — the regular fire covers today

#### Scenario: Deadline falls back to revealCron

- **WHEN** a game has no `lockCron`
- **THEN** both guards SHALL be computed against the next `revealCron` occurrence

#### Scenario: Unparseable deadline cron skips the game gracefully

- **WHEN** a game's deadline cron fails to parse while the gate evaluates a replay
- **THEN** the gate SHALL log the error and decline the replay, and other games' replays SHALL proceed

#### Scenario: Multi-day gap fires at most once

- **WHEN** a game's question was missed on three consecutive days and both guards pass
- **THEN** exactly one question replay SHALL fire

#### Scenario: Regular fires pass the gate

- **WHEN** the tick fires the `:question` job on schedule
- **THEN** the gate SHALL allow it without evaluating the guards

### Requirement: Owner Notification On Unrecoverable Quiz

When the `:question` gate declines a replay, it SHALL notify the deployment owner via `sdk.dmOwner`, naming the game and the replayed slot's date. The DM text SHALL resolve through `sdk.t()` with entries in both the plugin's `en` and `fr` dictionaries. No owner DM SHALL be sent for allowed replays or for missed lock/reveal/prep slots.

#### Scenario: Lost quiz day notifies the owner

- **WHEN** a game's question replay is declined because guard (b) fails
- **THEN** the owner SHALL receive a DM naming the game and the missed date
- **AND** the DM string SHALL come from the plugin's registered dictionary via `sdk.t()`

#### Scenario: Successful catch-up is silent

- **WHEN** a game's question replay passes the gate
- **THEN** no owner DM SHALL be sent

### Requirement: Trivia Specs Declare Replay Windows

Trivia SHALL recover missed fires through the core replay pass, not its own handler. Each game's `:lock`, `:reveal` and `:question` specs SHALL declare `replayWindowMinutes: 20160` (the full lookback); `:prep` SHALL declare none. The core pass's slot ordering SHALL give each game the round's chronology, and its one-replay-per-job rule SHALL bound a multi-day gap to one fire per spec.

#### Scenario: Reveal replays before the next question

- **WHEN** the process was down from 16:00 yesterday (after the 15:00 lock, before the 17:00 reveal) to 10:30 today, past today's 10:00 question
- **THEN** yesterday's reveal replay SHALL complete before today's question replay is evaluated

#### Scenario: Prep is never replayed

- **WHEN** a game's `:prep` slot was missed and no other spec's was
- **THEN** nothing SHALL fire for that game and no owner DM SHALL be sent
