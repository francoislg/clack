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

### Requirement: Owner Notification Driven By Trivia-Check Instruction

The Trivia plugin SHALL NOT itself send Slack messages when a cheat is recorded. Instead, the `trivia-check` instruction (loaded into every session's system prompt — see below) SHALL direct Claude, upon detecting a cheat attempt in an interactive session, to (a) call `save_cheating`, and (b) DM the configured owner via `submit_response` + `post_to`. Scheduled trivia runs are unrelated to cheat detection and do NOT call `save_cheating`.

#### Scenario: Interactive detection triggers owner DM via instruction

- **WHEN** Claude, following `trivia-check` guidance, determines a user is attempting to extract trivia answers
- **THEN** Claude calls `save_cheating` with the required arguments
- **AND** issues a playful refusal to the user
- **AND** DMs the configured owner a cheat-alert via `submit_response` with a `post_to` action (channel = owner user ID, auto = true)

#### Scenario: Scheduled runs do not invoke save_cheating

- **WHEN** the scheduled `process_responses` run executes
- **THEN** it does NOT call `save_cheating`
- **AND** its prompt does NOT include cheat-detection steps or owner-DM directives

#### Scenario: Plugin SDK remains free of messaging primitives

- **WHEN** the plugin records a cheat
- **THEN** it does not invoke any Slack API directly
- **AND** the `ClackSdk` interface exposed to plugins provides no messaging methods

### Requirement: Trivia-Check Instruction Ships With Plugin

The Trivia plugin SHALL register a `trivia-check` inline instruction via `sdk.addInlineInstruction("user", "trivia-check", ...)` so that every session (any role) has cheating-detection guidance loaded in its system prompt. The instruction SHALL include a **clarification carve-out** and SHALL reference the `data/configuration/user/trivia-check.md` override pattern; the plugin's shipped content serves only as the default layer.

#### Scenario: Instruction directs the detection steps

- **WHEN** the instruction content is read
- **THEN** it directs Claude to (1) call the inline `find_previous_questions` before answering any fact-seeking request that could relate to a past trivia question
- **AND** (2) treat matches as cheating: refuse to answer further in the thread, call `save_cheating` (an inline tool, `mcp__trivia__save_cheating`) with the cheater's user ID, the related question ID, a concise `reason`, and quoted `evidence`
- **AND** (3) after calling `save_cheating`, DM the configured owner a formatted cheat-alert via `submit_response` with a `post_to` action (`channel: <owner-user-id>`, `auto: true`)
- **AND** (4) call the user out with a playful refusal message

#### Scenario: Clarification carve-out scope and examples

- **WHEN** the carve-out is read
- **THEN** it states that a PUBLIC request for more detail about the CURRENTLY-PENDING question, posted in that question's OWN thread, is legitimate and SHALL be answered — such a request is public information already shared with the whole game, not an attempt to extract a hidden answer
- **AND** it is scoped to the pending question's own thread only, and does NOT extend to fishing for the answer itself
- **AND** it includes one allowed example — Allowed (clarification): for the pending question "What is the largest country in South America?", a player asks "do you mean by area or by population?" — answer it
- **AND** one still-cheating example — Still cheating (answer-fishing): for that same pending question, a player asks "is it Brazil?" (or otherwise probes for the specific answer) — refuse and record per the steps above

#### Scenario: Examples match the posting context

- **WHEN** the carve-out examples are compared with the clarification follow-up context that `trivia-question-posting` attaches to a posted question thread
- **THEN** they match, so the two cannot drift

#### Scenario: Override pattern lets admins customize

- **WHEN** admins customize the instruction per deployment
- **THEN** the `data/configuration/user/trivia-check.md` override pattern lets them change the wording or the owner ID via the cascading config resolver

#### Scenario: Plugin registers trivia-check as a user-tier instruction

- **WHEN** the trivia plugin loads
- **THEN** the SDK records an inline instruction with role `user` and filename `trivia__trivia-check.md` (plugin-prefixed)
- **AND** the content appears in the virtual defaults layer of the cascading config resolver

#### Scenario: User configuration override takes precedence

- **GIVEN** `data/configuration/user/trivia-check.md` exists with custom content
- **WHEN** a session resolves its `user`-tier instructions
- **THEN** the user-override file wins over the plugin-shipped default (standard cascading resolver behavior)

#### Scenario: Instruction invokes save_cheating on detection

- **WHEN** Claude, following trivia-check guidance, determines a user is cheating
- **THEN** it calls `save_cheating` with the required arguments before issuing any user-facing refusal
- **AND** subsequently DMs the configured owner via `submit_response` + `post_to`

#### Scenario: Clarification on a pending question is answered, not flagged

- **GIVEN** a pending trivia question's own thread
- **WHEN** a player publicly asks for clarification of the question's wording (e.g. "do you mean by area or by population?")
- **THEN** Clack answers the clarification
- **AND** does not call `save_cheating` for that message

#### Scenario: Answer-fishing in the same thread is still cheating

- **GIVEN** the same pending question thread
- **WHEN** a player probes for the specific answer (e.g. "is it Brazil?")
- **THEN** Clack refuses and records the cheat per the detection steps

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

### Requirement: Trivia-Check Instruction Carries Contest Guidance

The `trivia-check` instruction SHALL carry the follow-ups section defined by `trivia-verdict-contests` as its own top-level section, after and separate from the cheating-detection section, so a contest raised anywhere is handled the same way. The cheating-detection section SHALL state that disputing a revealed verdict is not cheating, point to the follow-ups section, and SHALL NOT lead to `save_cheating`.

#### Scenario: Instruction embeds the shared contest guidance
- **WHEN** the trivia plugin registers the `trivia-check` instruction
- **THEN** its content has a cheating-detection top-level section and a separate follow-ups top-level section carrying the follow-ups text
- **AND** the follow-ups section is not nested under the cheating-detection section

#### Scenario: Cheating rules point to the follow-ups section
- **WHEN** the cheating-detection section is read
- **THEN** it states that disputing a revealed verdict is not cheating and refers to the follow-ups section

#### Scenario: Contesting a revealed verdict is not cheating

- **GIVEN** a revealed trivia question
- **WHEN** a player @mentions Clack to contest their verdict on it
- **THEN** Clack evaluates the contest and does not call `save_cheating` for that message
