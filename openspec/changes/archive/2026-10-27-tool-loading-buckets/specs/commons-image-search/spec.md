# Spec Delta

## MODIFIED Requirements

### Requirement: Commons image-search MCP tool conforms to the visual-questions external contract

The plugin SHALL expose a single MCP tool `find_subject` on its on-demand group `commons-image-search:search` (resolved name `mcp__commons-image-search_search__find_subject`), with a description that identifies it as a trivia image source. Trivia discovers image sources by description, so the tool name is not load-bearing. The tool SHALL accept one required argument `query: string` (non-empty, ≤ 200 characters).

#### Scenario: Tool discovered by its description

- **GIVEN** the plugin is installed and its `find_subject` tool is registered through the handle returned by `sdk.registerToolGroup("search", { description })`
- **AND** the turn loaded `commons-image-search:search` (a trivia question or prep spec pre-attaches it via `attachedTopics`, or Claude attached it)
- **WHEN** trivia's visual-research subflow surveys the available tools
- **THEN** the tool is treated as an image source because its description identifies it as one, without any match on the tool name

#### Scenario: Successful subject lookup with Wikidata QID

- **GIVEN** the query `"Eiffel Tower"` resolves to a Wikipedia page with `wikibase_item: "Q243"` and a populated `thumbnail.source`
- **WHEN** the tool is called with `query: "Eiffel Tower"`
- **THEN** the result is multimodal: a data-mode image content block (`type: "image"` with base64 `data` and a `mimeType`); a text content block with `subjectId: "wikidata:Q243"`, `title: "Eiffel Tower"`, `imageUrl` set to the thumbnail URL, `format: "data"`, and license/attribution from Commons extmetadata

#### Scenario: Wikidata QID missing — slug fallback

- **GIVEN** the query resolves to a Wikipedia page where `wikibase_item` is absent (stub article, recently created, etc.)
- **WHEN** the tool processes the response
- **THEN** the response carries `subjectId: "wikipedia:<page-slug>"` (the page slug, URL-encoded the same way Wikipedia URLs encode it); all other fields are populated as in the QID case

#### Scenario: Empty query is rejected

- **WHEN** the tool is called with `query: ""`
- **THEN** the tool returns a structured error `{ kind: "notFound" }` (or `{ kind: "unknown" }` with a descriptive message — either is acceptable; an empty query cannot match anything)

#### Scenario: Oversized query is rejected

- **WHEN** the tool is called with `query` longer than 200 characters
- **THEN** the tool returns a structured error indicating the query bound was exceeded
