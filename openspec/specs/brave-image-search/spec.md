# brave-image-search Specification

## Purpose
Covers the stateless brave-image-search plugin, whose `find_image` MCP tool serves trivia's visual questions as an image source backed by Brave image search. It returns an inline image with metadata (hashed `subjectId`, unknown license, domain attribution) and structured errors, including `keyMissing` when no API key is set.

## Requirements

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

### Requirement: Successful result carries a data-mode image block and a metadata text block

On success the tool SHALL return a multimodal MCP tool result containing an **image content block** in data mode, `{ "type": "image", "data": "<base64 of the downloaded image bytes>", "mimeType": "<image/...>" }`, and a **text content block** carrying JSON metadata with the fields `source`, `subjectId`, `title`, `imageUrl`, `license`, `attribution`, and `format`.

#### Scenario: Metadata block contents

- **WHEN** the tool returns a successful result
- **THEN** the text content block is `{ "source": "brave", "subjectId": "brave:<sha256-hash-prefix>", "title": "<Brave result title>", "imageUrl": "<top result's image URL>", "license": "unknown", "attribution": "via <source-domain>", "format": "data" }`

#### Scenario: Chosen image is downloaded and base64-encoded

- **WHEN** the plugin has chosen an image result
- **THEN** it downloads the chosen image and base64-encodes it into the data-mode image block
- **AND** it returns no URL-source image block, because the MCP `CallToolResult` content type only supports data-mode image blocks and URL-source blocks are not expressible as a tool result

### Requirement: subjectId is a deterministic SHA-256 hash of the image URL

The plugin SHALL derive `subjectId` from the chosen image URL via SHA-256, taking the first 12 hexadecimal characters of the hash and prefixing with `"brave:"`. The same image URL SHALL produce the same subjectId on every call (deterministic).

#### Scenario: Same image URL yields same subjectId

- **GIVEN** two separate calls produce the same chosen image URL (e.g., `https://cdn.example.com/abc.jpg`)
- **WHEN** the plugin computes `subjectId` for each
- **THEN** both calls return the same `subjectId: "brave:<12-hex-chars>"`

#### Scenario: Different image URLs yield different subjectIds

- **GIVEN** two calls produce different chosen image URLs
- **WHEN** the plugin computes `subjectId` for each
- **THEN** the resulting subjectIds differ (collision probability is negligible at 48 bits)

### Requirement: License is always "unknown"; attribution derived from source-page domain

The plugin SHALL set `license: "unknown"` (literal string) on every successful response and SHALL NOT attempt to infer license from the source page, since Brave Search results do not include licensing metadata. It SHALL derive `attribution` from the source page URL's host: `"via <host>"` when `new URL(result.source).host` succeeds and returns a non-empty string, and `"via Brave Search"` when the source URL cannot be parsed (malformed URL).

#### Scenario: Attribution from valid source domain

- **GIVEN** Brave returns a chosen result whose `source` field is `https://en.wikipedia.org/wiki/Foo`
- **WHEN** the plugin builds the metadata block
- **THEN** `attribution` is `"via en.wikipedia.org"`

#### Scenario: Attribution from another source domain

- **GIVEN** Brave returns a chosen result whose source page host is `imdb.com`
- **WHEN** the plugin builds the metadata block
- **THEN** `attribution` is `"via imdb.com"`

#### Scenario: Attribution fallback for malformed source URL

- **GIVEN** Brave returns a chosen result whose `source` field is malformed or missing
- **WHEN** the plugin attempts to derive the host
- **THEN** `attribution` is `"via Brave Search"`

### Requirement: Result filtering — JPEG/PNG/WebP/GIF only, top-10 cap

The plugin SHALL iterate through Brave's `results[]` array in rank order and select the first result whose image URL has a renderable extension (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif` — case-insensitive). The plugin SHALL NOT consider results past index 10 in the result list.

When no result in the top 10 has a renderable extension, the plugin SHALL return `{ kind: "notFound" }`.

#### Scenario: SVG result skipped, JPEG selected

- **GIVEN** Brave returns results where the top result is an SVG and the 2nd result is a JPEG
- **WHEN** the plugin iterates
- **THEN** the SVG is skipped and the JPEG is selected

#### Scenario: All top-10 results unsupported — notFound

- **GIVEN** the top 10 Brave results all have non-renderable extensions (SVG, BMP, TIFF, etc.) or no extension
- **WHEN** the plugin iterates
- **THEN** the tool returns `{ kind: "notFound", message: "no renderable image in top 10 results" }`

### Requirement: keyMissing returned when API key is unset

The plugin SHALL read `BRAVE_API_KEY` with `sdk.secrets.get`, from `<secure>/plugins/brave-image-search/.env`, and SHALL load even when it is unset. Until a key is added, `find_image` SHALL return `{ kind: "keyMissing", message }`, the message naming the missing config path, and SHALL NOT throw or log errors: `keyMissing` is the signal that lets trivia's visual research subflow move on.

#### Scenario: No key — keyMissing returned

- **GIVEN** `BRAVE_API_KEY` is absent from `<secure>/plugins/brave-image-search/.env`
- **WHEN** the tool is called
- **THEN** the tool returns `{ kind: "keyMissing", message: "<descriptive>" }` without making any HTTP requests

#### Scenario: Plugin loads without key

- **GIVEN** no Brave API key is configured at boot
- **WHEN** the plugin loads
- **THEN** the plugin loads successfully; the tool registers in the MCP server; subsequent calls return `keyMissing`

### Requirement: Structured error returns on failure

The plugin SHALL return a structured error result (matching the visual-questions contract's `SourceError` shape) on every failure mode and SHALL NOT throw exceptions out of the tool call. It SHALL use `kind: "keyMissing"` for an unset API key, `"notFound"` for zero results or no renderable top-10 result, `"rateLimit"` for a 429, `"network"` for a 5xx, a timeout, or a connection failure, and `"unknown"` for a malformed 200 response.

#### Scenario: 429 on initial and retry — rateLimit

- **GIVEN** Brave returns 429 on the initial request and 429 on the retry
- **WHEN** the plugin processes the responses
- **THEN** the tool returns `{ kind: "rateLimit", message: "<descriptive, including upstream status>" }`

#### Scenario: 429 then 200 — successful retry

- **GIVEN** Brave returns 429 once, then 200 on retry with valid results
- **WHEN** the plugin processes the second response
- **THEN** the tool returns the successful multimodal result

#### Scenario: 5xx error — network

- **GIVEN** Brave returns 500 on initial and 500 on retry
- **WHEN** the plugin processes the responses
- **THEN** the tool returns `{ kind: "network", message: "<descriptive>" }`

#### Scenario: Timeout — network

- **GIVEN** the Brave Search request does not complete within 5 seconds
- **WHEN** the timeout fires
- **THEN** the tool returns `{ kind: "network", message: "<timeout message>" }`

#### Scenario: Connection failure — network

- **GIVEN** the connection to Brave Search fails
- **WHEN** the plugin processes the failure
- **THEN** the tool returns `{ kind: "network", message: "<descriptive>" }`

#### Scenario: Empty results — notFound

- **GIVEN** Brave returns 200 with `{ "results": [] }`
- **WHEN** the plugin processes the response
- **THEN** the tool returns `{ kind: "notFound", message: "<descriptive>" }`

#### Scenario: Malformed response — unknown

- **GIVEN** Brave returns 200 with valid JSON but the `results` array is missing or malformed
- **WHEN** the plugin processes the response
- **THEN** the tool returns `{ kind: "unknown", message: "<descriptive>" }`

### Requirement: Authentication and rate-limit headers

The plugin SHALL include the following headers on every outbound request to Brave:

- `X-Subscription-Token: <api-key>` (the Brave free-tier authentication header).
- `Accept: application/json`.
- A descriptive `User-Agent` identifying the bot/project (e.g., `Clack-Trivia-Image-Search/1.0`).

The plugin SHALL implement bounded retry-with-backoff: one retry with 1-second jittered backoff on 429, one retry with 500ms jittered backoff on 5xx. Timeout per HTTP call SHALL be 5 seconds.

#### Scenario: Headers set on outbound request

- **WHEN** the plugin issues a Brave Search request
- **THEN** the request includes `X-Subscription-Token`, `Accept: application/json`, and a descriptive `User-Agent`

### Requirement: Stateless plugin — no caching

The plugin SHALL NOT cache responses, in memory or on disk. Each `find_image` call SHALL perform a fresh HTTP request to Brave Search.

#### Scenario: Repeated calls hit upstream fresh

- **GIVEN** the same query is sent twice within a single trivia run
- **WHEN** the plugin processes each call
- **THEN** both calls perform full HTTP round-trips to Brave (no plugin-side cache)
