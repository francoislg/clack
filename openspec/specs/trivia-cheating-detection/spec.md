# trivia-cheating-detection Specification

## Purpose

Records and reports cheating attempts in the Trivia game. A `save_cheating` MCP tool persists each report to a per-game log under `data/plugins/trivia/games/<name>/cheats.json` and increments a cumulative per-user counter on the global `users.json`, then signals the caller (Claude) to DM the configured owner. Detection itself is driven by the `trivia-check` instruction, loaded into every session's system prompt.

## Requirements

### Requirement: Save Cheating Tool

The Trivia plugin SHALL expose a `save_cheating` MCP tool that records a cheat attempt against a user within a specified game, increments the user's global cheat counter, and signals the caller to notify the owner. The tool SHALL be callable by sessions whose user meets the `member` role (the lowest tier), because cheating evidence can surface in any session — including sessions belonging to the cheater themselves.

#### Scenario: Recording a cheat persists the report into the game's directory

- **WHEN** `save_cheating` is called with `game: "main"` and valid arguments
- **THEN** the system appends an entry `{ cheaterUserId, questionId, reason, evidence, detectedAt }` to `data/plugins/trivia/games/main/cheats.json`
- **AND** increments the `cheatAttempts` counter on the cheater's entry in the global `data/plugins/trivia/users.json` (initializing to 1 if the field did not exist)
- **AND** returns a payload containing the cheater's new `totalAttempts` and a flag directing the caller to DM the owner

#### Scenario: Cheat tallies are global across games

- **GIVEN** user `U123` has `cheatAttempts: 3` in the global `users.json` (from prior offenses in `games/main/`)
- **WHEN** `save_cheating` is called with `game: "sandbox", cheaterUserId: "U123", ...`
- **THEN** a new entry is appended to `games/sandbox/cheats.json`
- **AND** the global `users.json` updates `U123`'s `cheatAttempts` to `4`
- **AND** `games/main/cheats.json` is unchanged

#### Scenario: Unknown game rejected

- **WHEN** `save_cheating` is called with `game: "ghost"` (not in the registry)
- **THEN** the tool returns a structured "unknown game" error
- **AND** no file is created or modified

#### Scenario: Disabled game refuses cheat write

- **GIVEN** `config.trivia.games[]` contains `{ name: "retired", enabled: false, ... }`
- **WHEN** `save_cheating` is called with `game: "retired"` and otherwise-valid args
- **THEN** the tool returns a structured "game is disabled" error
- **AND** `games/retired/cheats.json` is unchanged
- **AND** the global `users.json` is unchanged

#### Scenario: Tool is available to member role

- **WHEN** a session's user has role `member` (or higher)
- **THEN** `save_cheating` appears in the session's MCP catalog

#### Scenario: Tool call is suppressed from Slack task cards

- **WHEN** `save_cheating` is invoked during a session
- **THEN** no task card for the call appears in the Slack streaming UI
- **AND** the tool's server-side effects (per-game cheats.json append, global counter increment, return payload) still occur unchanged

#### Scenario: New cheat carries the current season tag when seasons are enabled for the game

- **GIVEN** `trivia.seasons.enabled` is `true` and `games/main/seasons.json` has a current entry with slug `"august-2026"`
- **WHEN** `save_cheating` is called with `game: "main"` and records a cheat
- **THEN** the new entry in `games/main/cheats.json` includes `season: "august-2026"`
- **AND** the user's `cheatAttempts` counter is incremented (the counter is NOT scoped per-season or per-game)

#### Scenario: cheatAttempts persists across season rollover

- **GIVEN** user U123 has `cheatAttempts: 4` from previous seasons (across any games)
- **AND** the named game's season has rolled over to `"september-2026"` since their last offense
- **WHEN** `save_cheating` is called with `game: "main", cheaterUserId: "U123"`
- **THEN** the user's `cheatAttempts` becomes `5` in the global `users.json`
- **AND** the new entry in `games/main/cheats.json` is tagged `season: "september-2026"`

#### Scenario: New cheat carries no season tag when seasons are disabled

- **GIVEN** `trivia.seasons.enabled` is `false`
- **WHEN** `save_cheating` is called with `game: "main"` and records a cheat
- **THEN** the new entry in `games/main/cheats.json` contains no `season` field

#### Scenario: save_cheating arguments

- **WHEN** `save_cheating` is called
- **THEN** it SHALL accept `game` (string, required) — the game slug; validated against `config.trivia.games[]` per the `trivia-games` capability. Unknown name → structured "unknown game" error; `enabled: false` entry → structured "game is disabled" error (cheat reports are writes)
- **AND** `cheaterUserId` (string, required) — the Slack user ID of the person who cheated; MUST be the author of the evidence message/reaction
- **AND** `questionId` (string, required) — the ID of the trivia question (within the named game) the cheating concerns
- **AND** `reason` (string, required) — a concise description of what was observed
- **AND** `evidence` (string, optional) — supporting detail (e.g., a quoted message, a reaction timestamp)

#### Scenario: Cheat report is written only to the named game's file

- **WHEN** `save_cheating` records a cheat for a game
- **THEN** the cheat report SHALL be appended to `data/plugins/trivia/games/<game>/cheats.json` — never to a flat-file `cheats.json` at the trivia root, and never to another game's file
- **AND** the `cheatAttempts` counter on the user record in the global `data/plugins/trivia/users.json` SHALL be incremented; the counter is **global, not per-game** — a cheater's tally is cumulative across every game they cheat in

#### Scenario: Tool description forbids hearsay and disclosure

- **WHEN** the `save_cheating` tool description is read
- **THEN** it SHALL instruct Claude that the cheater must be the author of the evidence message
- **AND** that third-party or hearsay reports are never acceptable
- **AND** that the tool call and its purpose MUST NOT be mentioned in any user-facing output

#### Scenario: Season tag comes from the game's own timeline

- **GIVEN** `trivia.seasons.enabled` is `true`
- **WHEN** `findCurrentSeason(games/<game>/seasons.json, now)` returns a season
- **THEN** each new entry written to the game's `cheats.json` SHALL include a `season: string` field equal to that season's slug
- **AND** the `cheatAttempts` counter on the user record SHALL continue to be cumulative across seasons AND across games

#### Scenario: New cheat carries no season tag during a season gap

- **GIVEN** `trivia.seasons.enabled` is `true`
- **WHEN** `findCurrentSeason` returns `null` (gap) for the game's timeline
- **THEN** no `season` field is written on new cheat entries

### Requirement: TriviaUser cheatAttempts Field

The `TriviaUser` record persisted in the global `users.json` SHALL include an optional `cheatAttempts` numeric field representing the total count of cheat reports against that user, cumulative across all games and seasons.

The field SHALL default to absent (undefined) for users who have never been reported, remaining backwards compatible with existing `users.json` files.

#### Scenario: Existing users.json loads without modification

- **WHEN** the trivia data layer loads `users.json` written before this change
- **THEN** each user record loads successfully
- **AND** the `cheatAttempts` field is undefined for users who have not been reported

#### Scenario: First cheat initializes counter

- **GIVEN** a user `U123` with no prior cheat reports
- **WHEN** `save_cheating` is called with `cheaterUserId: "U123"`
- **THEN** the user's record in the global `users.json` has `cheatAttempts: 1`

#### Scenario: Subsequent cheats increment counter

- **GIVEN** a user `U123` with `cheatAttempts: 3`
- **WHEN** `save_cheating` is called with `cheaterUserId: "U123"`
- **THEN** the user's record has `cheatAttempts: 4`

### Requirement: Cheat Report Log

The Trivia plugin SHALL maintain a `cheats.json` file inside each registered game's directory (`data/plugins/trivia/games/<game>/cheats.json`), storing that game's full list of cheat reports as an append-only array. Each game's `cheats.json` is independent — a cheat recorded in `games/sandbox/cheats.json` is NOT visible to tools reading `games/main/cheats.json`.

#### Scenario: Cheat entry fields

- **WHEN** a cheat entry is written
- **THEN** it SHALL contain `cheaterUserId`, `questionId`, `reason`, optional `evidence`, and `detectedAt` (ISO 8601 timestamp)

#### Scenario: Cheat entry carries the active season slug

- **GIVEN** `trivia.seasons.enabled` is `true`
- **WHEN** `findCurrentSeason(games/<game>/seasons.json, now)` returns a season at write time
- **THEN** each entry SHALL also contain `season` (string, the active season's slug)

#### Scenario: Cheat entry carries no season when seasons are off or in a gap

- **WHEN** seasons are disabled or the game's timeline is in a gap at write time
- **THEN** no `season` field is written

#### Scenario: Cheat report is appended to the named game's file

- **WHEN** `save_cheating` records a report with `game: "main"`
- **THEN** the entry is appended to the existing `games/main/cheats.json` array
- **AND** previously recorded entries in `games/main/cheats.json` are preserved in original order
- **AND** other games' `cheats.json` files are unchanged

#### Scenario: First cheat creates the file

- **WHEN** `save_cheating` is invoked with `game: "main"` and `games/main/cheats.json` does not yet exist
- **THEN** the plugin creates the file with a one-element array
- **AND** creates the parent data directory if missing

### Requirement: `remove_cheat` admin tool removes a report and decrements the counter

The Trivia plugin SHALL expose a `remove_cheat` MCP tool, gated to the `admin` role and registered on the `trivia:management` on-demand group (`mcp__trivia_management__remove_cheat`), that removes cheat report(s) from a game's `cheats.json` and reverses their effect on the global cumulative `cheatAttempts` counter. Removal SHALL NOT emit any Slack message (no inverse of the `save_cheating` owner DM).

#### Scenario: Tool arguments

- **WHEN** `remove_cheat` is called
- **THEN** it accepts `game` (string, required) — the game slug, validated against `config.trivia.games[]` per the `trivia-games` capability (unknown → structured "unknown game" error; disabled → structured "game is disabled" error)
- **AND** `cheaterUserId` (string, required) — the Slack user ID whose cheat report is being removed
- **AND** `questionId` (string, required) — the question the removed report(s) concern

#### Scenario: Removal matches both fields and decrements the counter

- **WHEN** `remove_cheat` runs
- **THEN** it removes EVERY entry in `data/plugins/trivia/games/<game>/cheats.json` whose `cheaterUserId` AND `questionId` both match the arguments, preserving the order of all other entries
- **AND** it decrements the global `cheatAttempts` counter on the cheater's record in `data/plugins/trivia/users.json` by the number of reports removed, floored at 0 (the counter never goes negative)

#### Scenario: Result reports the removal and a refresh hint

- **WHEN** `remove_cheat` returns after a removal
- **THEN** the result reports the number of reports removed and the cheater's new `cheatAttempts` total
- **AND** because cheats filter scoring at reveal time, when the affected question has already been revealed the result indicates that the posted reveal card can be refreshed via the existing reprocess flow (`compute_answers` reprocess → `refresh_question_cards`)

#### Scenario: Removing a cheat deletes the report and decrements the counter

- **GIVEN** `games/main/cheats.json` contains one entry `{ cheaterUserId: "U1", questionId: "Q1", reason: "...", detectedAt: "..." }` and `U1` has `cheatAttempts: 3` in the global `users.json`
- **WHEN** `remove_cheat({ game: "main", cheaterUserId: "U1", questionId: "Q1" })` is called by an admin
- **THEN** the matching entry is removed from `games/main/cheats.json` and other entries keep their order
- **AND** `U1`'s `cheatAttempts` becomes `2` in the global `users.json`
- **AND** the result reports `1` report removed and the new total `2`

#### Scenario: Multiple matching reports are all removed and counted

- **GIVEN** `games/main/cheats.json` contains two entries for `(U1, Q1)` and `U1` has `cheatAttempts: 5`
- **WHEN** `remove_cheat({ game: "main", cheaterUserId: "U1", questionId: "Q1" })` is called
- **THEN** both entries are removed
- **AND** `U1`'s `cheatAttempts` becomes `3`

#### Scenario: Counter floors at zero

- **GIVEN** `games/main/cheats.json` contains one entry for `(U1, Q1)` and `U1` has `cheatAttempts: 0` (drifted)
- **WHEN** `remove_cheat({ game: "main", cheaterUserId: "U1", questionId: "Q1" })` is called
- **THEN** the entry is removed
- **AND** `U1`'s `cheatAttempts` stays `0` (floored, never negative)

#### Scenario: No matching cheat is a safe no-op

- **WHEN** `remove_cheat` is called with a `(cheaterUserId, questionId)` pair that matches no entry
- **THEN** the tool returns a structured "no matching cheat" result
- **AND** `cheats.json` and the global `users.json` are unchanged (idempotent, safe to retry)

#### Scenario: Removal sends no Slack message

- **WHEN** `remove_cheat` removes a report
- **THEN** no owner DM or other Slack message is emitted

#### Scenario: Tool is admin-gated and always-on

- **WHEN** the trivia plugin loads
- **THEN** `remove_cheat` is registered with role `admin` through the `trivia:management` handle's `registerTool`
- **AND** an admin session sees it only after `attach_integration("trivia:management")`
- **AND** a session whose user role is below `admin` does not see the tool in its MCP catalog

### Requirement: Cheat data is admin-only on read

Any MCP tool that exposes the contents of any game's `cheats.json` — directly or in any derived shape (e.g. a per-question cheater list, a per-user cheat history, an aggregate count keyed to identifiable users) — SHALL be gated to the `admin` role or stricter.

#### Scenario: Read-side gate complements the write-side constraint

- **GIVEN** `save_cheating` is callable by `member`, but its description forbids surfacing the call
- **WHEN** cheat data is consumable by tools (see `trivia-question-search` → `get_question_history`)
- **THEN** the read side SHALL be access-controlled so cheater identities never reach a non-admin session's MCP catalog
- **AND** the owner DM produced as a side effect of `save_cheating` is not affected by this requirement; it is a server-initiated message to the configured deployment owner, not a tool result returned to a session

#### Scenario: Per-question cheater lookup is admin-only

- **WHEN** any tool that returns cheater identities for a given `(game, questionId)` is registered with the SDK
- **THEN** its role gate is `admin` or stricter
- **AND** sessions whose user role is below `admin` do not see the tool in their MCP catalog

#### Scenario: Member-tier search tools do not leak cheater identities

- **WHEN** `find_previous_questions` (or any future member-tier discovery tool) is invoked
- **THEN** the response contains no field naming any user as a cheater
- **AND** the response contains no aggregated cheat counter keyed to a specific user

#### Scenario: Owner DM side effect is unchanged

- **WHEN** `save_cheating` records a cheat
- **THEN** the deployment owner DM is delivered as before
- **AND** no role gate on read tooling is applied to that DM (it is a server-initiated message, not a tool result)

### Requirement: save_cheating notifies the owner

The Trivia plugin SHALL notify the configured owner of a recorded cheat from the `save_cheating` tool itself. The cheating-check rules SHALL direct Claude to call `save_cheating` silently on a detected cheat attempt in an interactive session and SHALL NOT direct it to add a `post_to` action for the owner. Scheduled trivia runs are unrelated to cheat detection and do NOT call `save_cheating`.

#### Scenario: Interactive detection records and notifies through the tool

- **WHEN** Claude, following the cheating-check rules, determines a user is attempting to extract trivia answers
- **THEN** Claude calls `save_cheating` with the required arguments
- **AND** declines to help the user
- **AND** adds no `post_to` action addressed to the owner

#### Scenario: Scheduled runs do not invoke save_cheating

- **WHEN** a scheduled trivia run executes
- **THEN** it does NOT call `save_cheating`
- **AND** its prompt does NOT include cheat-detection steps

### Requirement: Trivia-check instruction is a trigger

The Trivia plugin SHALL register a `trivia-check` inline instruction via `sdk.addInlineInstruction("user", "trivia-check", ...)` that every session loads. It SHALL be a short trigger directing Claude, before answering any general-knowledge question that could appear on a trivia card, to call the inline `find_previous_questions` with distinctive keywords and to follow the rules returned in its result. Admins override it at `data/configuration/user/trivia-check.md`.

#### Scenario: Instruction is a trigger

- **WHEN** the instruction content is read
- **THEN** it directs Claude to call `find_previous_questions` with keywords before answering a general-knowledge question, with no exception for questions that seem harmless
- **AND** to make, in the same step, a call with no arguments that returns the latest questions across every game
- **AND** it names what does not need the check: questions about the product, the codebase, the user's technical work, or the conversation itself
- **AND** it directs Claude to follow the rules the tool's result returns

#### Scenario: Instruction stays small

- **WHEN** the plugin registers the instruction
- **THEN** its content is under 1,500 bytes

#### Scenario: Plugin registers trivia-check as a user-tier instruction

- **WHEN** the trivia plugin loads
- **THEN** the SDK records an inline instruction with role `user` and filename `trivia__trivia-check.md`

#### Scenario: User configuration override takes precedence

- **GIVEN** `data/configuration/user/trivia-check.md` exists with custom content
- **WHEN** a session resolves its `user`-tier instructions
- **THEN** the override wins over the plugin-shipped default

### Requirement: Cheating-check rules

The Trivia plugin SHALL define one cheating-check rules text, returned with the inline `find_previous_questions` result. It SHALL tell Claude how to judge whether a returned question is related, the clarification and duplicate-inquiry carve-outs, to give a plausible good-faith reason the benefit of the doubt, how to decline by delivery mode, and to call `save_cheating` silently on a detected attempt.

#### Scenario: Clarification carve-out scope and examples

- **WHEN** the rules are read
- **THEN** they state that a public request to clarify the wording of the currently-pending question, posted in that question's own thread, is answered and is not cheating
- **AND** they include the allowed example ("do you mean by area or by population?" for "What is the largest country in South America?") and the still-cheating example ("is it Brazil?")

#### Scenario: Examples match the posting context

- **WHEN** the carve-out examples are compared with those in the question-thread creation context
- **THEN** they match, so the two cannot drift

#### Scenario: Contesting a revealed verdict is not cheating

- **WHEN** the rules are read
- **THEN** they state that disputing a revealed verdict is not cheating and does not lead to `save_cheating`
- **AND** they direct Claude, outside the question's own thread, to attach `trivia:play` for the follow-up rules

#### Scenario: Decline pitched to the audience

- **WHEN** the rules describe declining a detected attempt
- **THEN** a private delivery mode (direct message, DM-first, assistant side panel) allows a playful refusal
- **AND** a public mode calls for a light, factual decline with no gloating

#### Scenario: Clarification on a pending question is answered, not flagged

- **GIVEN** a pending trivia question's own thread
- **WHEN** a player publicly asks for clarification of the question's wording
- **THEN** Clack answers the clarification and does not call `save_cheating`
