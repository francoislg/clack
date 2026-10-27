# Spec Delta

## MODIFIED Requirements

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
