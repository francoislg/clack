# commons-image-search Specification

## Purpose
Covers the stateless commons-image-search plugin, whose `find_subject` MCP tool serves trivia's visual questions as an image source backed by Wikimedia Commons without an API key. It returns a preferred thumbnail image with license and attribution from Commons metadata, follows Wikimedia API etiquette, and returns structured errors on failure.

## Requirements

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

### Requirement: Commons image-search success result

On success the tool SHALL return a multimodal MCP tool result containing an image content block in data mode, `{ "type": "image", "data": "<base64 of the downloaded thumbnail.source bytes>", "mimeType": "<image/...>" }`, and a text content block carrying JSON metadata. The MCP `CallToolResult` content type only supports data-mode image blocks; URL-source blocks are not expressible as a tool result, so the plugin downloads the thumbnail and base64-encodes it.

#### Scenario: Metadata text block shape

- **WHEN** the tool returns successfully
- **THEN** the text content block carries `{ "source": "commons", "subjectId": "<namespaced-id>", "title": "<canonical title>", "imageUrl": "<thumbnail.source URL>", "license": "<license string or 'unknown'>", "attribution": "<attribution string or 'via Wikimedia Commons'>", "format": "data" }`

#### Scenario: imageUrl is always the thumbnail render

- **WHEN** the tool returns successfully
- **THEN** `imageUrl` is always the `thumbnail.source` URL (not `originalimage.source`)
- **AND** the downloaded bytes — and any downstream re-fetch for the Slack file-upload hop — are the rasterized render rather than an SVG master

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

### Requirement: License and attribution from Commons extmetadata with graceful degradation

The plugin SHALL fetch the chosen thumbnail's Commons `imageinfo` (with `iiprop=url|extmetadata`) to populate the metadata text block's `license` (from `extmetadata.LicenseShortName`, else `extmetadata.UsageTerms`) and `attribution` (from `extmetadata.Artist`, else `extmetadata.Credit`) fields. The plugin SHALL NOT fail the tool call when license or attribution metadata is missing — these fields degrade gracefully.

#### Scenario: Preferred fields win over fallbacks

- **GIVEN** the chosen thumbnail's Commons file has both `LicenseShortName` and `UsageTerms`, and both `Artist` and `Credit`, in `extmetadata`
- **WHEN** the tool returns
- **THEN** `license` is extracted from `LicenseShortName` (preferred) and `attribution` from `Artist` (preferred)

#### Scenario: Fallback fields used when preferred fields are absent

- **GIVEN** the chosen thumbnail's Commons file has `UsageTerms` but no `LicenseShortName`, and `Credit` but no `Artist`, in `extmetadata`
- **WHEN** the tool returns
- **THEN** `license` is extracted from `UsageTerms` and `attribution` from `Credit`
- **AND** HTML tags in the extracted attribution value are stripped before storage

#### Scenario: License populated from extmetadata

- **GIVEN** the chosen thumbnail's Commons file has `LicenseShortName: "CC BY-SA 4.0"` and `Artist: "<a href=\"...\">Alice Photographer</a>"`
- **WHEN** the tool returns
- **THEN** the metadata block contains `license: "CC BY-SA 4.0"` and `attribution: "Alice Photographer"` (HTML stripped)

#### Scenario: License missing — defaults applied

- **GIVEN** the chosen thumbnail's Commons file has no `LicenseShortName`, `UsageTerms`, `Artist`, or `Credit` in `extmetadata`
- **WHEN** the tool returns
- **THEN** the metadata block contains `license: "unknown"` and `attribution: "via Wikimedia Commons"` (the tool succeeds; the visual-questions reveal renders `📷 Image via Wikimedia Commons`)

### Requirement: Structured error returns on failure

The plugin SHALL return a structured error result (matching the visual-questions contract's `SourceError` shape) on every failure mode, with `kind` one of `"notFound"`, `"rateLimit"`, `"network"`, `"unknown"`, or `"unsupportedFormat"`. The plugin SHALL NOT throw exceptions out of the tool call. Every error path SHALL return a structured result.

#### Scenario: Unmatched query — notFound

- **WHEN** the query is empty or matches no page
- **THEN** the tool returns `{ kind: "notFound" }`

#### Scenario: Rate limit on Wikipedia or Commons — rateLimit

- **GIVEN** Wikipedia or Commons returns 429 or 503
- **WHEN** the plugin's bounded retry budget is exhausted
- **THEN** the tool returns `{ kind: "rateLimit" }`

#### Scenario: Other upstream failures — network

- **WHEN** an upstream returns another 5xx response after one retry, or the request fails on DNS/connection
- **THEN** the tool returns `{ kind: "network" }`

#### Scenario: Missing expected fields — unknown

- **WHEN** the response is HTTP 200 with valid JSON but lacks expected fields (no `thumbnail.source`, no expected page structure)
- **THEN** the tool returns `{ kind: "unknown" }`

#### Scenario: SVG or oversized thumbnail — unsupportedFormat

- **WHEN** `thumbnail.source` is an SVG (detected by `.svg` URL extension before download, or by an `image/svg+xml` Content-Type on download), or the downloaded thumbnail exceeds the size cap (5 MB)
- **THEN** the tool returns `{ kind: "unsupportedFormat" }`
- **AND** this covers degenerate cases, since Wikipedia normally renders PNG thumbnails even for SVG masters

#### Scenario: Wikipedia returns 404

- **GIVEN** the query does not match any Wikipedia article
- **WHEN** Wikipedia REST returns 404
- **THEN** the tool returns `{ kind: "notFound", message: "<descriptive>" }`

#### Scenario: Rate-limit retry then surface

- **GIVEN** Wikipedia REST returns 429 twice in a row (the plugin's bounded retry budget)
- **WHEN** the tool exhausts retries
- **THEN** the tool returns `{ kind: "rateLimit", message: "<descriptive, including upstream status>" }`

#### Scenario: Rate-limit retry then success

- **GIVEN** Wikipedia REST returns 429 once, then 200 on retry
- **WHEN** the tool processes the second response
- **THEN** the tool returns the successful multimodal result (the retry is transparent to Claude)

#### Scenario: Malformed response — unknown error

- **GIVEN** Wikipedia REST returns 200 with valid JSON but the response lacks `thumbnail.source` AND lacks `originalimage.source`
- **WHEN** the tool processes the response
- **THEN** the tool returns `{ kind: "unknown", message: "<descriptive>" }`

#### Scenario: Network timeout

- **GIVEN** the Wikipedia REST request does not complete within 5 seconds
- **WHEN** the timeout fires
- **THEN** the tool returns `{ kind: "network", message: "<timeout message>" }`

### Requirement: Wikimedia API etiquette

The plugin SHALL set a descriptive `User-Agent` header on every Wikipedia REST and Commons API request, following Wikimedia's User-Agent policy. The header value SHALL include the bot/project name (e.g., `Clack-Trivia-Image-Search/1.0`).

The plugin SHALL implement bounded retry-with-backoff for `429` and `503` responses: a maximum of 2 retries with jittered exponential backoff starting at 500ms. Each HTTP call SHALL time out after 5 seconds.

#### Scenario: User-Agent set on outbound requests

- **WHEN** the plugin issues a Wikipedia REST or Commons API request
- **THEN** the request includes a `User-Agent` header identifying the bot/project (not an empty or default User-Agent)

#### Scenario: Bounded retries on rate-limit

- **GIVEN** the upstream returns 429 (or 503) on the initial request
- **WHEN** the plugin retries
- **THEN** the retry uses exponential backoff with jitter; after at most 2 retries the plugin gives up and returns `{ kind: "rateLimit" }`

### Requirement: Stateless plugin — no caching, no API key

The plugin SHALL NOT cache responses, in memory or on disk. Each `find_subject` call SHALL perform fresh HTTP requests to Wikipedia REST and Commons API.

The plugin SHALL NOT require any API key or admin credential to operate. The Wikipedia REST and Commons APIs are keyless.

#### Scenario: Repeated calls hit upstream fresh

- **GIVEN** the same query is sent twice within a single trivia run
- **WHEN** the plugin processes each call
- **THEN** both calls perform full HTTP round-trips to Wikipedia/Commons (no plugin-side cache); identical responses on both calls are coincidental, not cached

#### Scenario: Plugin loads without configuration

- **GIVEN** no `commons-image-search` configuration is present in `config.json` or `data/auth/`
- **WHEN** the plugin loads
- **THEN** the plugin loads successfully and registers its tool (no `keyMissing` error, no config-required gate)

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
