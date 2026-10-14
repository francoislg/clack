# trivia-teams Specification

## Purpose
Trivia teams mode groups players into named rosters configured per season, game, or workspace, and scores those teams alongside free agents. It covers how the teams fields cascade and enable the mode, roster validation, the team scoring strategies, team standings projected from the recorded answers, and all-time team totals matched by name across seasons.
## Requirements
### Requirement: Four independent teams fields cascade season → game → workspace

The trivia config SHALL support five OPTIONAL structural fields on `SeasonEntry`, `TriviaGame`, and `TriviaConfig`: `teams` (roster), `teamsEnabled` (boolean), `teamsFinaleIndividuals` (boolean), `teamsScoring` (mode string), and `answeringType` (`"individual" | "byTeam"`). Each field SHALL resolve independently first-wins across `season → game → workspace → default`, via a bespoke resolver in `domain/teams/`.

#### Scenario: Season roster overrides game roster wholesale

- **WHEN** a game defines `teams` and its active season also defines `teams`
- **THEN** the season roster is used as-is (whole-roster replace) and the game roster is ignored

#### Scenario: Fields cascade independently

- **WHEN** a season sets only `teamsEnabled: true` and the workspace defines `teams`
- **THEN** the effective config is enabled with the workspace roster — the season's enablement does not mask the lower-tier roster

#### Scenario: Defaults when unset everywhere

- **WHEN** no tier sets any teams field
- **THEN** the resolved config is `teamsEnabled: false`, empty roster, `teamsScoring: "one-right-is-right"`, `teamsFinaleIndividuals: false`, `answeringType: "individual"`, and trivia behaves exactly as before this feature

#### Scenario: Teams fields bypass the cascade-axis registry

- **WHEN** the teams fields are resolved
- **THEN** resolution does NOT go through `CascadeAxes` / `AXIS_REGISTRY`, since these are structural-special fields with no slot tier

### Requirement: Roster presence never activates teams mode

`teamsEnabled` SHALL default to `false`, and a roster defined at any tier SHALL be inert until some tier explicitly sets `teamsEnabled: true`. An effective `teamsEnabled: true` with an EMPTY effective roster SHALL resolve to teams mode OFF.

#### Scenario: Workspace roster with no enablement

- **WHEN** the workspace defines `teams` but no tier sets `teamsEnabled`
- **THEN** every game plays individual trivia, unchanged

#### Scenario: Enabled with empty effective roster resolves off

- **WHEN** effective `teamsEnabled` is `true` but the effective roster is empty or absent
- **THEN** teams mode is OFF for that game (no zero-team reveal) and the `list_games` projection surfaces a warning for the misconfiguration

### Requirement: Roster shape and validation

A roster SHALL be `Array<{ name: string; userIds: string[] }>` storing Slack user ids only (display names are resolved at render time from the central users registry). At write time the system SHALL reject: empty team names, duplicate team names (case-insensitive — `"Red"` and `"red"` collide), empty `userIds` arrays, and a user id appearing in more than one team of the same roster.

#### Scenario: Overlapping membership rejected

- **WHEN** an admin writes a roster where the same user id appears in two teams
- **THEN** the write fails with an error naming the duplicated user

#### Scenario: Duplicate team names rejected case-insensitively

- **WHEN** an admin writes a roster containing teams named `"Red"` and `"red"`
- **THEN** the write fails with an error naming the colliding team name

#### Scenario: Unknown users render gracefully

- **WHEN** a roster references a user id with no entry in the users registry
- **THEN** scoring counts their answers normally and rendering falls back to the raw id

### Requirement: Team scoring strategy registry

Team scoring SHALL be implemented as a registry `Record<TeamsScoringMode, TeamScoringStrategy>` where each strategy exposes `scoreQuestion(memberAnswers, questionPoints) → number`. The mapped type SHALL make a mode without a strategy a compile error, and consumers SHALL NOT branch on the mode value outside the registry. The launch modes SHALL be `"one-right-is-right"` (the default) and `"total-points"`.

#### Scenario: one-right-is-right scores at most one point per question

- **WHEN** three members of a team answer a question correctly under `"one-right-is-right"`
- **THEN** the team earns exactly 1 point for that question

#### Scenario: total-points sums member correctness

- **WHEN** three members of a team answer a question correctly under `"total-points"`
- **THEN** the team earns 3 points for that question

#### Scenario: New mode requires a registry entry

- **WHEN** a new `TeamsScoringMode` value is added without a corresponding registry entry
- **THEN** compilation fails

### Requirement: Team scoring inputs are scored member answers and the question's points

`memberAnswers` SHALL be the filtered list of SCORED answers to one question from that team's members: pending freeform rows (`correct === undefined`), cheater rows, and the bot are already excluded by the caller, and a member who did not answer contributes no element. `questionPoints` SHALL be the question's stamped worth, 1 unless the points axis raised it, so team scoring is points-aware, consistent with points-primary individual scoring.

#### Scenario: No member answered

- **WHEN** no member of a team answered a question
- **THEN** `memberAnswers` is an empty array and every launch strategy returns 0 for it

#### Scenario: one-right-is-right pays the question's points

- **WHEN** at least one member answers correctly under `"one-right-is-right"`
- **THEN** the team earns the question's points for that question (1 on an ordinary question)

#### Scenario: total-points sums the question's points over correct members

- **WHEN** members answer a question correctly under `"total-points"`
- **THEN** the team earns the sum over correct members of the question's points (the count of correct member answers on an ordinary question)

### Requirement: Team standings are a pure projection over unchanged answers

For INDIVIDUAL-answering questions, `computeTeamStandings(answers, roster, mode, filterSeason)` SHALL compute team scores purely from existing `SubmittedAnswer` records, applying the same exclusions as `computeLeaderboard`: pending freeform rows (`correct === undefined`), flagged cheaters, and the bot user. For questions stamped `answeringType: "byTeam"`, team scores SHALL come from the team-answer slots instead (see `trivia-team-answering`).

#### Scenario: Membership edits recompute retroactively

- **WHEN** a free agent with prior correct answers this season is added to a team
- **THEN** the next computation credits the team for those individual-answering questions as if the player had been a member from the start, with no data backfill

#### Scenario: answers.json is untouched

- **WHEN** teams mode is enabled and individual-answering questions are answered and revealed
- **THEN** answer records are written in exactly the same shape as individual mode
- **AND** no fields are added to answer records and no team attribution is persisted onto them

#### Scenario: Mixed scope sums both paths

- **WHEN** the scope contains both individual-answering questions and questions stamped `answeringType: "byTeam"`
- **THEN** each team's score sums both paths

### Requirement: Free agents play individually alongside teams

Players not present in any team of the effective roster SHALL continue to answer, score, and appear as individuals on every teams-mode surface. Individual scoring data SHALL remain available regardless of teams mode (`retrieve_scores` continues to serve the individual leaderboard).

#### Scenario: Free agent in the standings table

- **WHEN** the reveal standings render with teams mode on and a non-team player answered this season
- **THEN** that player gets their own column after the team columns, with their individual counts

### Requirement: Team all-time by exact name match over stamped season history

A team's all-time score SHALL be the sum of its per-season scores across ended seasons whose STAMPED roster contains the same team name (case-insensitive match), each ended season scored with its stamped roster and stamped scoring mode, plus the live season scored with the live effective roster and mode. A team whose name appears in no prior stamped roster SHALL have no all-time value (its All Time cell renders empty).

#### Scenario: Returning team accumulates

- **WHEN** "Red" exists in the stamped roster of one ended season (score 17) and in the live season (score 14)
- **THEN** Red's all-time is 31

#### Scenario: Casing-only re-entry keeps history

- **WHEN** a team stamped as `"Red"` in an ended season re-enters as `"red"`
- **THEN** its history is NOT severed, consistent with the case-insensitive duplicate-name validation rule

#### Scenario: First-season team has no all-time

- **WHEN** a team name appears only in the live season's roster
- **THEN** its All Time cell is empty while other columns' All Time cells still render

#### Scenario: Renaming severs history

- **WHEN** a team is renamed between seasons (beyond a casing-only change)
- **THEN** the new name starts with no all-time history (name match is the only identity)

