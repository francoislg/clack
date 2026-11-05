# Trivia Visual Questions

## Purpose

Image-medium questions for the Trivia plugin, enabling identification, claim, and freeform-answer templates with visual prompts alongside the existing text-medium modalities. Combines image-search MCP plugins with Claude's image inspection, subject-level dedup, and direct public-URL rendering (the prompt builds the Block Kit `image` block from `media.url`) for seamless visual question delivery.

## Requirements

### Requirement: promptMedium axis on question records and configuration

The system SHALL persist `promptMedium: "text" | "image"` on every newly-written `TriviaQuestion` record. The system SHALL accept a `promptMedium` weight map of the shape `Record<"text" | "image", number>` (non-negative integer weights) at three cascade tiers: `config.trivia.promptMedium`, `SeasonEntry.promptMedium`, and `SeasonFormatSlot.promptMedium`, and SHALL reject maps with all-zero weights or keys other than `"text"` and `"image"`.

#### Scenario: Resolution priority on each get_ideas call

- **WHEN** `get_ideas` resolves the `promptMedium` weights
- **THEN** it uses, in priority order: (1) the slot's `promptMedium` (when the active season has a `format` and the resolved slot has the field); (2) the season's `promptMedium` (when set on the current `SeasonEntry`); (3) `config.trivia.promptMedium`; (4) the default `{ text: 1, image: 0 }` (text-only generation)
- **AND** it re-reads these sources on every `get_ideas` call (no caching)

#### Scenario: Invalid weight maps are rejected

- **WHEN** a configuration sets a `promptMedium` map whose weights are all zero, or that contains a key other than `"text"` and `"image"`
- **THEN** the system rejects the configuration

#### Scenario: Legacy record without promptMedium reads as text

- **GIVEN** a stored `TriviaQuestion` record with no `promptMedium` field
- **WHEN** any code path reads the record
- **THEN** the system treats it as `promptMedium: "text"`

#### Scenario: Default configuration generates text-only questions

- **GIVEN** no `promptMedium` weights are set at any cascade tier
- **WHEN** `get_ideas` is called repeatedly
- **THEN** `suggestedPromptMedium` is always `"text"`

#### Scenario: Slot weights override season weights

- **GIVEN** `config.trivia.promptMedium: { text: 1, image: 0 }`
- **AND** the active season's `promptMedium: { text: 1, image: 1 }`
- **AND** the active slot's `promptMedium: { text: 0, image: 1 }`
- **WHEN** `get_ideas` rolls for that slot
- **THEN** `suggestedPromptMedium` is always `"image"` (slot's all-image weights win)

### Requirement: media field on image-medium questions

When `TriviaQuestion.promptMedium === "image"`, the record SHALL carry a `media: { kind: "image", url: string, altText: string, subjectId: string, title: string, license?: string, attribution?: string }` field. When `promptMedium` is `"text"` (or absent), the record SHALL NOT carry a `media` field. `media.url` SHALL be an HTTPS URL. `media.altText` SHALL be non-empty (used for accessibility and as the rendered Slack `alt_text`).

#### Scenario: Image-medium question carries media

- **WHEN** `save_question` writes a question with `promptMedium: "image"`
- **THEN** the stored record has a `media` object with `kind`, `url`, `altText`, `subjectId`, and `title` populated, and no `slackFileId` / `slackFileUrl`

#### Scenario: Text-medium question rejects media

- **WHEN** `save_question` is called with `promptMedium: "text"` (or absent) and a `media` argument
- **THEN** the tool returns an error explaining that media is only allowed on image-medium questions

#### Scenario: subjectId is source-namespaced

- **WHEN** an image-medium record stores `media.subjectId`
- **THEN** it is a source-namespaced identifier of the form `"<source>:<id>"` (e.g., `"wikidata:Q243"`, `"commons:File:Eiffel_Tower.jpg"`, `"tmdb:m-550"`, `"brave:<hash>"`) — whatever the originating image-search plugin returned
- **AND** Trivia does NOT constrain the namespace or the id format; `find_previous_subjects` matches the exact stored string

### Requirement: image medium combines freely with all three answer formats

The `promptMedium` and `answersFormat` axes SHALL roll independently in `get_ideas`. All six combinations of `promptMedium × answersFormat` SHALL be permitted: `image + choice` (identification template + N options), `image + boolean` (claim template), and `image + freeform` (typed-identification template) are all first-class shapes. The system SHALL NOT impose a cross-axis constraint at `get_ideas`, at `save_question`, or anywhere else.

#### Scenario: Image + boolean uses a claim-based template

- **WHEN** Claude writes an image+boolean question
- **THEN** it uses a *claim-based* template: the image is evidence, and the statement asserts an identity or property about it ("This is the flag of Ecuador. T/F")
- **AND** the distractor lives in the claim — typically a swap to a confusable subject when the rolled polarity is FALSE

#### Scenario: Image + freeform uses a typed-identification template

- **WHEN** Claude writes an image+freeform question
- **THEN** it uses a *typed-identification* template: a templated prompt ("Who is this?", "What animal is this?", "Which landmark is shown?") + text input
- **AND** `expectedAnswer` is the subject's canonical title from the image-search tool's metadata block (`title` field)
- **AND** `acceptableAnswers` MAY enumerate observed variants (e.g., "Eiffel Tower" / "La Tour Eiffel")
- **AND** the reveal-time Haiku judge (from the freeform proposal) handles spelling forgiveness and multi-guess rejection

#### Scenario: All three image-medium combinations roll naturally

- **GIVEN** `promptMedium: { text: 0, image: 1 }` and `answersFormat: { boolean: 1, choice: 1, freeform: 1 }`
- **WHEN** `get_ideas` is called many times
- **THEN** the three answer-formats appear in roughly equal proportions, all with `suggestedPromptMedium: "image"`

#### Scenario: Image + boolean saves successfully

- **WHEN** `save_question` is called with `promptMedium: "image"`, `answersFormat: "boolean"`, `isTrue: true`, and a valid `media` object
- **THEN** the question is persisted with all three fields and no validation error

#### Scenario: Image + choice saves successfully

- **WHEN** `save_question` is called with `promptMedium: "image"`, `answersFormat: "choice"`, valid `choices` + `correctIndex`, and a valid `media` object
- **THEN** the question is persisted with all fields and no validation error

#### Scenario: Image + freeform saves successfully

- **WHEN** `save_question` is called with `promptMedium: "image"`, `answersFormat: "freeform"`, `expectedAnswer: "Capybara"`, optional `acceptableAnswers: ["Hydrochoerus hydrochaeris"]`, and a valid `media` object
- **THEN** the question is persisted with `media`, `expectedAnswer`, and `acceptableAnswers`; the reveal flow will use the existing freeform Haiku judge for answer validation

### Requirement: image medium reuses the standard category pool

Image-medium questions SHALL draw `categories.ideas` from the existing `data/plugins/trivia/categories.json` pool, using the same season/slot category cascade and recent-exclusion window as text-medium questions. `get_ideas` SHALL roll `suggestedPromptMedium` independently of category selection and return category ideas from the same pool regardless of the rolled medium.

#### Scenario: No separate visual pool

- **WHEN** an image roll needs categories
- **THEN** the system maintains no separate visual category pool, `add_categories`/`remove_categories` take no `pool` argument, and `get_ideas` performs no empty-pool fallback for image rolls

#### Scenario: Unusable visual subject is handled by the re-roll budget

- **WHEN** an image roll lands on a category for which no usable visual subject can be found
- **THEN** the prompt's visual research subflow handles it via its re-roll budget (re-roll candidates, then re-roll to a different category in `categories.ideas`, then fall back to text-medium) — see the image-inspection and retry-budget requirements below

#### Scenario: Image roll draws from the standard pool

- **GIVEN** `categories.json` contains the standard seeded list
- **AND** `get_ideas` rolls `suggestedPromptMedium: "image"`
- **WHEN** the response is returned
- **THEN** `categories.ideas` is drawn from `categories.json` (the same pool used for text rolls), filtered by the active season/slot categories and the recent-exclusion window

#### Scenario: Image roll on a non-visual category degrades to text

- **GIVEN** `promptMedium: { text: 0, image: 1 }` and the rolled category has no usable visual subject
- **WHEN** the visual research subflow exhausts its candidate and category re-rolls
- **THEN** the visual path aborts and falls back to the text-medium path for the same `answersFormat × questionType`; no error surfaces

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

### Requirement: Image-search tool argument contract

Each image-search tool SHALL accept at minimum `query: string` (required, non-empty, ≤ 200 characters) — the subject hint — and SHALL reject empty or oversized queries with a structured error. Tools MAY accept additional optional arguments (e.g., `category: string`, `imageKind: "poster" | "still"`); the trivia prompt is agnostic to these and reads the tool's description to determine how to invoke it.

#### Scenario: Empty or oversized query is rejected

- **WHEN** an image-search tool is called with an empty `query` or one longer than 200 characters
- **THEN** the tool returns a structured error

### Requirement: Image-search tool return contract

On success, an image-search tool SHALL return a multimodal MCP tool result containing both:

1. **An image content block** carrying the downloaded bytes, in the MCP `CallToolResult` image shape:

   ```
   { type: "image", data: "<base64>", mimeType: "image/<jpeg|png|webp|gif>" }
   ```

2. **A text content block** carrying metadata JSON, whose `imageUrl` SHALL always be populated:

   ```
   { "source": "<plugin-name>",
     "subjectId": "<source-namespaced-id>",
     "title": "<canonical title>",
     "imageUrl": "<upstream HTTPS URL — always populated>",
     "license": "<license string, optional, may be 'unknown'>",
     "attribution": "<attribution string, optional>",
     "format": "data" }
   ```

#### Scenario: Image bytes are returned inline

- **WHEN** an image-search tool succeeds
- **THEN** the plugin downloads the upstream image, base64-encodes it (≤ 5 MB, raster formats only — SVG rejected), and returns it inline so Claude can inspect the pixels
- **AND** there is no URL-source mode

#### Scenario: No URL-source image block

- **WHEN** a plugin returns an image in an MCP tool result
- **THEN** it uses `{ type: "image", data, mimeType }`, the only image shape in the MCP tool-result content union; `source: { type: "url", url }` is the Anthropic Messages-API shape, not an MCP tool-result shape, so plugins cannot return a URL-source image block (see design.md Decision 5)

#### Scenario: imageUrl serves the post-time upload

- **WHEN** `post_questions` later handles the question
- **THEN** it uses `imageUrl` to re-fetch and upload to Slack with a neutral filename — the plugin downloaded the bytes for Claude's inspection; `post_questions` re-fetches them for the upload

#### Scenario: format is a forward-compat discriminator

- **WHEN** a plugin fills the metadata `format` field
- **THEN** the value is always `"data"`; the field is retained as a forward-compat discriminator in case a future transport adds a URL-source variant

### Requirement: Source-namespaced subjectId

Each image-search plugin SHALL prefix its `subjectId` with a stable identifier for the source. Cross-namespace matching SHALL NOT be performed: `tmdb:m-550` and `wikidata:Q172241` are distinct keys even if they refer to the same subject, and trivia's `find_previous_subjects` matches exact strings.

#### Scenario: Plugins follow the example prefixes

- **WHEN** a plugin builds a `subjectId`
- **THEN** it SHOULD follow these examples: `commons:File:Eiffel_Tower.jpg` or `wikidata:Q243`; `tmdb:m-550` (movie), `tmdb:tv-1399` (series), `tmdb:p-287` (person); `inaturalist:46327`; `mbid:550e8400-...` (Cover Art Archive / MusicBrainz UUIDs); `jikan:1`, `jikan:c-1`; `openlibrary:OL27448M`; `nasa:PIA12345`; `met:436532`; `brave:<sha256-of-imageUrl, first 12 chars>` (generic search, URL hash since no native ID)

### Requirement: Image-search tool error contract

On failure, an image-search tool SHALL return a structured error result with `kind` in the discriminated union:

```
{ kind: "notFound" | "rateLimit" | "network" | "tooLarge" | "unsupportedFormat" | "unknown" | "keyMissing", message: string }
```

Trivia SHALL treat every error kind identically (re-roll). `keyMissing` SHALL be returned when the plugin's required API key is unset; the trivia prompt treats it as "tool unavailable for this run" and tries the next available image-search tool.

#### Scenario: Oversized image error kind is informational

- **WHEN** an image exceeds the plugin's byte cap
- **THEN** the plugin MAY report it as either `tooLarge` or `unsupportedFormat` — the shipped Commons and Brave plugins fold the >5 MB case into `unsupportedFormat`
- **AND** the distinction is informational, since trivia re-rolls on either

### Requirement: Claude inspects the image before writing the question

The visual research subflow in the question-posting prompt SHALL include an **image inspection gate** that runs after an image-search tool returns and before any statement is written, evaluating the tool's inline image on four checks (see scenarios). If check (1), (2), or (3) fails, Claude SHALL re-roll the research subflow; check (4) observations SHALL carry forward into statement writing.

#### Scenario: The four inspection checks

- **WHEN** Claude runs the image inspection gate
- **THEN** it evaluates (1) **Subject match** — does the image depict the subject named in the metadata? (Wikipedia main images are occasionally diagrams, coats of arms, maps, or tangentially-related photos rather than canonical subject depictions.)
- **AND** (2) **Subject clarity** — is the subject clearly visible without heavy obstruction or competing subjects? Is the angle, scale, and quality sufficient for a player to recognize or evaluate it?
- **AND** (3) **Answer leakage** — does the image contain text, captions, watermarks, labels, or any other in-image content that reveals the answer?
- **AND** (4) **Distinguishing features** — what is visually evident in the image that can inform distractor choice (for choice template) or identity-swap selection (for boolean claim template)?

#### Scenario: Re-roll options on a failed check

- **WHEN** check (1), (2), or (3) fails
- **THEN** Claude re-rolls either by calling the same image-search tool with a different `query`, by switching to a different available image-search tool, or by moving to a different category from `categories.ideas`
- **AND** the failure is silent (no tool error) — same pattern as the duplicate-detection step

#### Scenario: Distinguishing features inform the statement

- **WHEN** Claude writes the statement after inspection
- **THEN** the choice path uses the check (4) observations for distractor selection, and the boolean claim path uses them for identity-swap selection or image-grounded property selection

#### Scenario: Subject-mismatch image triggers re-roll

- **GIVEN** Claude called an image-search tool with `query: "Eiffel Tower"`
- **AND** the returned image is a 19th-century engineering diagram, not a photograph of the tower
- **WHEN** Claude inspects the inline image
- **THEN** Claude judges subject-match failed (the engineering diagram is not what players will recognize as the Eiffel Tower) and re-rolls — either by calling the same tool with a refined query, switching to a different image-search tool, or moving to a different category

#### Scenario: Image with text overlay triggers re-roll

- **GIVEN** Claude called an image-search tool with `query: "Cardinal"` and the returned image has the caption "Northern Cardinal" baked into the lower-right corner
- **WHEN** Claude inspects the image
- **THEN** Claude judges answer-leakage failed and re-rolls

#### Scenario: Clean image passes inspection and informs statement

- **GIVEN** Claude called an image-search tool with `query: "Capybara"` and the returned image is a clear photo of a single capybara on a grassy bank
- **WHEN** Claude inspects the image
- **THEN** all four checks pass, Claude proceeds to the statement-writing step, and the observed distinguishing features (size, body shape, semi-aquatic setting) inform distractor selection for choice or claim selection for boolean

#### Scenario: Retry budget exhaustion falls back to text

- **GIVEN** Claude has attempted 3 candidates in a category, all failing inspection (subject-mismatch or text-overlay), then attempted 2 alternate categories, also failing
- **WHEN** the retry budget is exhausted
- **THEN** Claude aborts the visual path and re-rolls `get_ideas` once, allowing the next roll to produce a text-medium question if the visual roll fails again

### Requirement: Visual research retry budget

The visual research subflow SHALL allow up to 3 candidate re-rolls within the same category, then up to 2 category re-rolls (moving to a different entry in `categories.ideas`). When all attempts are exhausted, the visual path SHALL abort and re-roll the entire `get_ideas` call once.

#### Scenario: Exhausted budget degrades gracefully to text

- **WHEN** the budget is exhausted and `get_ideas` is re-rolled
- **THEN** the re-roll MAY yield `suggestedPromptMedium: "text"`, which is the expected graceful-degradation outcome (a text question instead of failing the cron fire entirely)

### Requirement: find_previous_subjects MCP tool for subject-level dedup

The system SHALL expose a `find_previous_subjects({ game, subjectId, season? })` MCP tool that returns saved questions whose `media.subjectId` matches the argument. The `season` argument SHALL accept `"all"` (default), `"current"`, or an explicit slug, with the same semantics as `find_previous_questions`. The response SHALL NOT include the answer key (`correctIndex`) for matching questions — same convention as `find_previous_questions`.

#### Scenario: Visual questions dedup by subject

- **GIVEN** visual questions whose statements are templated ("Who is this?", "What animal?")
- **WHEN** Claude checks for duplicates
- **THEN** it dedups by subject, since statement-text dedup via `find_previous_questions` is insufficient for visual questions; subject-level dedup is the correct key

#### Scenario: Response shape

- **WHEN** `find_previous_subjects` returns
- **THEN** the response is `{ matches: Array<{ id, statement, createdAt, postedAt?, processedAt?, media: { title, subjectId } }>, count }`

#### Scenario: Subject hit returns the prior question

- **GIVEN** a question saved with `media.subjectId: "wikidata:Q243"`
- **WHEN** `find_previous_subjects({ game, subjectId: "wikidata:Q243" })` is called
- **THEN** the response includes that question in `matches`

#### Scenario: Subject miss returns empty

- **WHEN** `find_previous_subjects` is called with a subjectId not present in any saved question
- **THEN** the response is `{ matches: [], count: 0 }`

#### Scenario: Legacy records without media are filtered

- **GIVEN** a game's saved questions include records from before this change (no `media` field)
- **WHEN** `find_previous_subjects` is called
- **THEN** legacy records are not included in `matches` (they have no subjectId to match)

### Requirement: reveal flow surfaces image attribution

When `process_reveal_answers` returns a reveal entry whose question has `media`, the payload SHALL include `media: { title, attribution?, license? }` on that entry. When rendering the reveal, the prompt SHALL add exactly one attribution `context` block above the closer unless both attribution and license are absent. The question card SHALL NOT include attribution at posting time (avoids leaking subject hints via the attribution string).

#### Scenario: Attribution context block text

- **WHEN** the prompt renders the reveal of an image-medium question
- **THEN** the `context` block text is `"📷 Image: <attribution> · <license>"` when both attribution and license are present, OR `"📷 Image: <attribution>"` when license is absent
- **AND** the block is omitted entirely when both are absent

#### Scenario: Reveal payload includes media metadata

- **GIVEN** a pending reveal for a question with `media.attribution: "Photo by X"` and `media.license: "CC-BY-SA-4.0"`
- **WHEN** `process_reveal_answers` returns its payload
- **THEN** `reveals[0].media` is `{ title, attribution: "Photo by X", license: "CC-BY-SA-4.0" }`

#### Scenario: Reveal payload excludes raw URL and subjectId

- **WHEN** `process_reveal_answers` returns a reveal entry for an image-medium question
- **THEN** the payload's `reveals[i].media` does NOT include `url` or `subjectId` (not needed for rendering and unnecessary leak surface)

### Requirement: post_questions hosts question images on Slack

Before posting a batch, `post_questions` SHALL host every Block Kit `image` block that carries an `image_url`: download the image, upload it to Slack unshared under a neutral filename, and replace `image_url` with `slack_file: { id }`. It SHALL host every image of the batch before posting the first question. The stored `postedBlocks` SHALL carry the hosted reference, so later repaints never fetch the upstream URL.

#### Scenario: Image block is posted as a Slack-hosted file

- **GIVEN** an image-medium question whose blocks include `{ type: "image", image_url: <media.url>, alt_text }`
- **WHEN** `post_questions` posts it
- **THEN** the posted image block is `{ type: "image", slack_file: { id: <uploaded file id> }, alt_text }` with no `image_url`
- **AND** the stored `postedBlocks` carry the same `slack_file` block

#### Scenario: Upload is unshared and does not reveal the subject

- **WHEN** `post_questions` uploads a question image
- **THEN** the upload names no channel, so no message is posted for the file
- **AND** the file is named `trivia-<questionId>.<ext>`, never the upstream filename

#### Scenario: Repaints reuse the hosted file

- **GIVEN** a posted question whose `postedBlocks` carry a `slack_file` image
- **WHEN** a roster update, lock, reveal or invalidation repaints the card
- **THEN** the repainted image block references the same `slack_file` id

#### Scenario: Every image is hosted before the first post

- **GIVEN** a batch of three image-medium questions
- **WHEN** `post_questions` runs
- **THEN** all three uploads finish before the first `chat.postMessage`

#### Scenario: A URL shared by two questions is hosted once

- **GIVEN** two items in the batch whose image blocks carry the same `image_url`
- **WHEN** `post_questions` hosts the batch
- **THEN** the image is downloaded and uploaded once, and both items' blocks reference the same `slack_file` id

#### Scenario: Blocks without an image are untouched

- **WHEN** an item's blocks contain no `image` block, or an `image` block that already uses `slack_file`
- **THEN** `post_questions` downloads and uploads nothing for that item and posts its blocks as given

### Requirement: Image hosting falls back to the upstream URL

When an image cannot be hosted, `post_questions` SHALL post that block with its original `image_url` and log a warning naming the question and the reason. Images Slack cannot render from `slack_file` (any type other than png, jpeg or gif), images over 5 MB, a failed download and a failed upload SHALL each fall back. A fallback SHALL NOT fail the item or the batch.

#### Scenario: Download failure keeps the upstream URL

- **GIVEN** an image-medium question whose upstream image returns HTTP 503
- **WHEN** `post_questions` posts it
- **THEN** the image block keeps its `image_url` and the question posts
- **AND** a warning names the question and the 503

#### Scenario: Unsupported format keeps the upstream URL

- **GIVEN** an upstream image served as `image/webp`
- **WHEN** `post_questions` hosts the batch
- **THEN** nothing is uploaded for it and the block keeps its `image_url`

#### Scenario: Oversize image keeps the upstream URL

- **GIVEN** an upstream image over 5 MB
- **WHEN** `post_questions` hosts the batch
- **THEN** nothing is uploaded for it and the block keeps its `image_url`
- **AND** a warning names the question and the size

#### Scenario: Non-public URLs are never downloaded

- **GIVEN** an image URL that is not `https:`, names `localhost` or a private, loopback or link-local IP address, or redirects to one (or redirects more than 5 times)
- **WHEN** `post_questions` hosts the batch
- **THEN** the download is refused, nothing is uploaded for it, and the block keeps its `image_url`

#### Scenario: Upload failure keeps the upstream URL

- **WHEN** the Slack upload fails or returns no file id
- **THEN** the block keeps its `image_url`, and the item's result is the same as without hosting
