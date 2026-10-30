# Spec Delta

## MODIFIED Requirements

### Requirement: Commons image-search MCP tool conforms to the visual-questions external contract

The plugin SHALL expose a single MCP tool `find_subject` on its on-demand group `commons-image-search:search` (resolved name `mcp__commons-image-search_search__find_subject`), with a description that identifies it as a trivia image source. The tool SHALL accept one required argument `wikipedia_title: string` (non-empty, ≤ 200 characters): the subject's exact English Wikipedia article title, opened directly rather than searched.

#### Scenario: Tool discovered by its description

- **GIVEN** the plugin is installed and its `find_subject` tool is registered through the handle returned by `sdk.registerToolGroup("search", { description })`
- **AND** the turn loaded `commons-image-search:search` (a trivia question or prep spec pre-attaches it via `attachedTopics`, or Claude attached it)
- **WHEN** trivia's visual-research subflow surveys the available tools
- **THEN** the tool is treated as an image source because its description identifies it as one, without any match on the tool name

#### Scenario: Successful subject lookup with Wikidata QID

- **GIVEN** the title `"Eiffel Tower"` resolves to a Wikipedia page with `wikibase_item: "Q243"` and a populated `thumbnail.source`
- **WHEN** the tool is called with `wikipedia_title: "Eiffel Tower"`
- **THEN** the result is multimodal: a data-mode image content block (`type: "image"` with base64 `data` and a `mimeType`); a text content block with `subjectId: "wikidata:Q243"`, `title: "Eiffel Tower"`, `imageUrl` set to the thumbnail URL, `format: "data"`, and license/attribution from Commons extmetadata

#### Scenario: Wikidata QID missing — slug fallback

- **GIVEN** the title resolves to a Wikipedia page where `wikibase_item` is absent (stub article, recently created, etc.)
- **WHEN** the tool processes the response
- **THEN** the response carries `subjectId: "wikipedia:<page-slug>"` (the page slug, URL-encoded the same way Wikipedia URLs encode it); all other fields are populated as in the QID case

#### Scenario: Empty query is rejected

- **WHEN** the tool is called with `wikipedia_title: ""`
- **THEN** the tool returns a structured error `{ kind: "notFound" }` (or `{ kind: "unknown" }` with a descriptive message — either is acceptable; an empty title cannot match anything)

#### Scenario: Oversized query is rejected

- **WHEN** the tool is called with `wikipedia_title` longer than 200 characters
- **THEN** the tool returns a structured error indicating the bound was exceeded

### Requirement: Thumbnail preference over originalimage

The plugin SHALL always use the `thumbnail.source` render from the Wikipedia REST page-summary response, at the width step `width` asks for (unchanged when `width` is absent), as both the downloaded image and the text metadata's `imageUrl`. The plugin SHALL NOT use `originalimage.source` even when it is present and points to a non-SVG asset.

#### Scenario: Flag query returns thumbnail PNG, not SVG master

- **GIVEN** the title `"Flag of Ecuador"` resolves to a Wikipedia page where `originalimage.source` ends in `.svg` and `thumbnail.source` ends in `.png` (a rasterized render)
- **WHEN** the tool processes the response
- **THEN** the returned `imageUrl` is the PNG thumbnail and the downloaded image bytes are that PNG render; the SVG master URL never appears in the tool result

#### Scenario: Subject with only an originalimage that is PNG still uses thumbnail

- **GIVEN** the title resolves to a page where `originalimage.source` is already PNG
- **WHEN** the tool processes the response
- **THEN** the result still uses `thumbnail.source` (smaller, faster, Slack-friendly), not the original

## ADDED Requirements

### Requirement: Optional width chooses a Wikimedia thumbnail step

`find_subject` SHALL accept an optional `width` from the enum 120, 250, 330, 500, 960, 1280, all standard Wikimedia thumbnail steps. A width SHALL replace the `<n>px-` step of the thumbnail URL and keep the rest of it. When the thumbnail URL has no `<n>px-` step, a call with `width` SHALL be refused with `{ kind: "notFound" }` saying the image cannot be resized, before any download.

#### Scenario: Smaller thumbnail

- **GIVEN** `thumbnail.source` is `https://thumb.example.org/wikipedia/commons/thumb/8/85/Tower.jpg/330px-Tower.jpg?utm_source=x`
- **WHEN** the tool is called with `width: 250`
- **THEN** the image is downloaded from `https://thumb.example.org/wikipedia/commons/thumb/8/85/Tower.jpg/250px-Tower.jpg?utm_source=x` and `imageUrl` is that URL

#### Scenario: License lookup is unchanged by width

- **WHEN** the tool is called with `width: 250`
- **THEN** the Commons `imageinfo` lookup uses the same source filename as without `width`

#### Scenario: Width outside the enum

- **WHEN** the tool is called with `width: 256`
- **THEN** the call is refused by argument validation and no Wikipedia request is made

#### Scenario: Thumbnail without a width step

- **GIVEN** `thumbnail.source` is a direct file URL with no `<n>px-` step
- **WHEN** the tool is called with `width: 250`
- **THEN** the tool returns `{ kind: "notFound" }` saying the image cannot be resized, without downloading it

#### Scenario: Width does not change the subject

- **WHEN** the same article is found with `width: 250` and with no `width`
- **THEN** both results carry the same `subjectId`
