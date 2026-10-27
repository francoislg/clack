# Spec Delta

## MODIFIED Requirements

### Requirement: external image-search MCP tool contract

Image sources SHALL be external Clack plugins that expose MCP tools, each delivered as its own OpenSpec change (`add-commons-image-search-plugin`, `add-brave-image-search-plugin`, etc.). The trivia plugin SHALL NOT contain any image-source code, registry, router, or priority table. This requirement and the image-search requirements after it document the contract those plugins MUST follow so the trivia prompt can use them uniformly.

#### Scenario: Plugins own their transport concerns

- **WHEN** an image-search plugin serves a request
- **THEN** the plugin is responsible for its own HTTP fetching and byte download (every plugin is data-mode — see the return contract), rate limit / retry / backoff handling, license + attribution metadata extraction, and key configuration and key-missing handling
- **AND** the trivia plugin neither knows the list of available image-search plugins nor routes between them beyond its question and prep specs pre-attaching the four bundled `<plugin>:search` groups by name; Claude inspects its tool list at runtime and picks the appropriate tool for the rolled category based on tool descriptions

#### Scenario: Image-search plugin returns a data-mode multimodal result

- **GIVEN** a Commons image-search plugin is installed and exposes a `find_subject(query)` tool described as a trivia image source on its `commons-image-search:search` group (resolved name `mcp__commons-image-search_search__find_subject`)
- **WHEN** Claude calls the tool with `query: "Eiffel Tower"`
- **THEN** the tool downloads the upstream thumbnail and returns a multimodal result with an image content block `{ type: "image", data: "<base64>", mimeType: "image/jpeg" }` (bytes ≤ 5 MB) AND a text content block `{ source: "commons", subjectId: "wikidata:Q243", title: "Eiffel Tower", imageUrl: "https://upload.wikimedia.org/.../thumbnail.jpg", license: "CC-BY-SA 4.0", attribution: "...", format: "data" }`

#### Scenario: imageUrl is preserved for the post-time re-fetch

- **GIVEN** an image-search tool returned a data-mode result whose metadata carries `imageUrl`
- **WHEN** the resulting question is later processed by `post_questions`
- **THEN** `post_questions` re-fetches `imageUrl` and uploads it to Slack (the inline bytes were for Claude's inspection only; they are not reused at post time)

#### Scenario: keyMissing skips the tool silently

- **GIVEN** an opt-in image-search plugin (e.g., TMDB) is installed but its API key is unset
- **WHEN** Claude calls one of its tools
- **THEN** the tool returns `{ kind: "keyMissing", message: "TMDB_API_KEY not configured" }`; the trivia prompt treats this as "tool unavailable" and either tries another image-search tool or falls back per the no-tool short-circuit

#### Scenario: No image-search tool available — visual path short-circuits to text

- **GIVEN** trivia rolls `suggestedPromptMedium: "image"`
- **AND** Claude surveys its available tools and none is described as a trivia image source (no image-search plugin installed)
- **WHEN** the visual research subflow reaches its tool-selection step
- **THEN** the subflow aborts the visual path without consuming the retry budget and falls back to the text-medium prompt path for the same `answersFormat × questionType`; no errors surface to end users

### Requirement: Image-search tool discovery by description

The trivia visual-research subflow SHALL discover image sources by reading each available tool's **description**, NOT by matching a substring in the tool's name. A tool is an image source when its description identifies it as one for trivia: it accepts a subject `query` and returns an image inline plus the metadata block defined by the return contract. Tool names are NOT load-bearing for discovery.

#### Scenario: Tool names are a readability aid only

- **WHEN** a plugin author names an image tool
- **THEN** they SHOULD give it a recognizable name (e.g. ending in `-image-search`) as a human-readability aid
- **AND** the binding signals for discovery are the description and the return/error contract

#### Scenario: Built-in tool names use the server name verbatim

- **GIVEN** built-in plugins register their image tools on a `search` group, whose server name is `<plugin>_search` with the hyphenated plugin name
- **WHEN** their tools are exposed to Claude
- **THEN** they resolve to e.g. `mcp__commons-image-search_search__find_subject` and `mcp__brave-image-search_search__find_image` — the Agent SDK uses the MCP server name verbatim, with no hyphen→underscore conversion
