# Spec Delta

## MODIFIED Requirements

### Requirement: Three MCP tools — one per TMDB content kind

The plugin SHALL expose three MCP tools on its on-demand group `tmdb-image-search:search` (`mcp__tmdb-image-search_search__*`): `find_movie` (searches movies, returns a textless backdrop scene still), `find_tv` (searches TV series, returns a textless backdrop scene still), and `find_person` (searches people — actors / crew — and returns a profile headshot). Each tool SHALL accept one required argument `query: string`.

#### Scenario: Query bounds are checked in-handler

- **WHEN** a tool receives a `query` that is blank (a whitespace-only query counts as empty) or longer than 200 characters after trimming
- **THEN** it is rejected in-handler with a structured error, never a schema-level throw

#### Scenario: Descriptions state the category fit

- **WHEN** Claude reads the tool descriptions
- **THEN** each DESCRIPTION states its category fit (e.g. `find_movie` → "Best for the Movies category"), so trivia's prompt — which discovers image sources by description, not by tool name — routes by the rolled category
- **AND** tool names are NOT load-bearing

#### Scenario: Movies category routes to find_movie

- **GIVEN** trivia's visual research subflow has the rolled category `"Movies"`
- **AND** the turn loaded `tmdb-image-search:search` (a trivia question or prep spec pre-attaches it via `attachedTopics`, or Claude attached it), so the three tools are in Claude's tool list
- **WHEN** Claude reads the tool descriptions to pick a tool
- **THEN** Claude calls `find_movie` (not `find_tv` or `find_person`)

#### Scenario: Actors category routes to find_person

- **GIVEN** the rolled category is `"Actors"`
- **WHEN** Claude reads the tool descriptions
- **THEN** Claude calls `find_person`

#### Scenario: Empty query is rejected (per tool)

- **WHEN** any of the three tools is called with `query: ""` (or a whitespace-only string)
- **THEN** the tool returns a structured error indicating the query was empty

#### Scenario: Oversized query is rejected (per tool)

- **WHEN** any of the three tools is called with `query` longer than 200 characters
- **THEN** the tool returns a structured error indicating the query bound was exceeded
