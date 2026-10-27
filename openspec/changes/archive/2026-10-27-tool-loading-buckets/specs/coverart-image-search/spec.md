# Spec Delta

## MODIFIED Requirements

### Requirement: Single keyless album-cover MCP tool

The plugin SHALL expose one MCP tool, `find_album`, on its on-demand group `coverart-image-search:search` (`mcp__coverart-image-search_search__find_album`). It SHALL accept one required `query: string` (non-empty, ≤ 200 characters; longer queries rejected with a structured error). Its DESCRIPTION SHALL identify it as a keyless album-cover source backed by MusicBrainz + the Cover Art Archive. The plugin SHALL need no API key or configuration.

#### Scenario: Album-cover category routes to find_album

- **GIVEN** trivia's visual research subflow has a rolled music-cover category
- **AND** the turn loaded `coverart-image-search:search` (a trivia question or prep spec pre-attaches it via `attachedTopics`, or Claude attached it)
- **AND** `find_album`'s description is present in Claude's tool list, describing it as good for "what album is this cover?" with an `artist album` or album-title query
- **AND** trivia discovers image sources by description, not by tool name
- **WHEN** Claude reads the descriptions to pick a tool
- **THEN** Claude calls `find_album` with a query naming the album (e.g. `"Pink Floyd Dark Side of the Moon"`)

#### Scenario: Empty query is rejected

- **WHEN** `find_album` is called with `query: ""`
- **THEN** the tool returns a structured error indicating the query was empty

#### Scenario: Oversized query is rejected

- **WHEN** `find_album` is called with `query` longer than 200 characters
- **THEN** the tool returns a structured error indicating the query bound was exceeded
