# Spec Delta

## MODIFIED Requirements

### Requirement: Brave image-search MCP tool conforms to the visual-questions external contract

The plugin SHALL expose a single MCP tool, `find_image`, on its on-demand group `brave-image-search:search`, with a description that identifies it as a trivia image source taking a subject `query` and returning an inline image plus metadata. Trivia discovers it by that description; the tool name is never matched. The tool SHALL accept one required argument `query: string` (non-empty, ≤ 200 characters; longer queries SHALL be rejected with a structured error).

#### Scenario: Tool discovered by description

- **GIVEN** the plugin is installed and its tool resolves to `mcp__brave-image-search_search__find_image`
- **AND** the turn loaded `brave-image-search:search` (a trivia question or prep spec pre-attaches it via `attachedTopics`, or Claude attached it)
- **WHEN** trivia's visual research subflow surveys the available tools
- **THEN** it identifies the tool as an image source from its description, not from its name

#### Scenario: Successful image lookup

- **GIVEN** Brave Search returns a result list with at least one JPEG/PNG/WebP/GIF image whose source page is `https://example.com/path`
- **WHEN** the tool is called with a non-empty `query` and the API key is configured
- **THEN** the result is multimodal: a data-mode image content block (`type: "image"` with base64 `data` and a `mimeType`); a text content block with `source: "brave"`, `subjectId` of the form `"brave:<12-hex-chars>"`, `imageUrl` set to the chosen image URL, `license: "unknown"`, `attribution: "via example.com"`, `format: "data"`

#### Scenario: Empty query is rejected

- **WHEN** the tool is called with `query: ""`
- **THEN** the tool returns a structured error indicating the query was empty

#### Scenario: Oversized query is rejected

- **WHEN** the tool is called with `query` longer than 200 characters
- **THEN** the tool returns a structured error indicating the query bound was exceeded
