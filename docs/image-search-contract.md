# Image-search plugin contract

The trivia plugin's **visual questions** feature (`promptMedium: "image"`) sources images from
external, independently-installed Clack plugins. Trivia contains **zero** image-source code — no
registry, no router, no adapter directory. Instead, any plugin that exposes an MCP tool matching
this contract becomes an image source that trivia's question-generation prompt can use.

This document is the contract those plugins MUST follow. Shipped implementations:
`commons-image-search`, `brave-image-search`.

## Enabling visual trivia rounds (admins)

Two steps, both required:

1. Set `promptMedium.image > 0` at some cascade tier (`config.trivia.promptMedium`, a season, a game,
   or a slot) — e.g. `"promptMedium": { "text": 3, "image": 1 }` for ~25% visual.
2. Install at least one image-search plugin. Start with `commons-image-search` (free, keyless — good
   coverage of flags, people, landmarks, paintings).

Visual coverage depends on which plugins are installed: keep your `categories.json` pool aligned with
what your installed plugins cover well. An image roll on a poorly-covered category simply re-rolls to a
text question (graceful — no error). With `image` weight at 0 (the default) **or** no image-search
plugin installed, behavior is identical to text-only trivia.

## Tool discovery — by description, not by name

Trivia's visual-research subflow discovers image sources by reading each available tool's
**description**, NOT by matching a substring in the tool's name. A tool is treated as an image
source when its description identifies it as one: it accepts a subject `query` (or structured subject arguments) and returns an
image inline plus the metadata block defined below. **Tool names are not load-bearing.**

> **Why not a name convention?** An earlier draft of this contract required the substring
> `image_search` in the tool name. That broke silently: the SDK uses the plugin's MCP server name
> **verbatim** (no hyphen→underscore conversion), so the built-in plugins' tools actually resolve to
> `mcp__commons-image-search_search__find_subject` / `mcp__brave-image-search_search__find_image` — which do not
> contain `image_search`. Discovery now keys off the description (which Claude reads anyway to pick a
> category-appropriate tool), so a naming slip can't disable a source.

Write a description that makes the tool's purpose and coverage unambiguous — that text IS the
contract Claude matches against. State that it takes a subject query, returns an inline image plus
metadata, and what subjects it covers well (see the shipped plugins' descriptions for the pattern).
Examples of well-covered sources:

- Wikipedia / Wikimedia Commons (`mcp__commons-image-search_search__find_subject`) — flags, people, landmarks, paintings
- Brave Search Images (`mcp__brave-image-search_search__find_image`) — generic web, long-tail subjects
- TMDB (`mcp__tmdb-image-search_search__find_movie` / `__find_tv` / `__find_person`) — movies/TV via textless backdrops by default (spoiler-safe scene stills; posters and title logos only when asked with `type`), actors via profile headshots; free key
- Cover Art Archive (`mcp__coverart-image-search_search__find_album`) — album covers, keyless (MusicBrainz + CAA)

A solid keyless/free-key stack: Commons (public-domain/canonical subjects + musician photos) +
TMDB (movies/TV/actors, free key) + Cover Art Archive (album covers, keyless).

A recognizable name is **recommended** for human readability (the shipped plugins use the
`*-image-search` server name), but it is not required and is never matched.

Register the tool on an on-demand group named `search` (`sdk.registerToolGroup("search", { description })`,
then `handle.registerTool(...)`), so it lives at `mcp__<plugin>_search__<tool>` and costs no turn that
doesn't load it. Trivia's question and prep specs pre-attach `<plugin>:search` for each shipped
image-search plugin (`IMAGE_SEARCH_TOPICS` in `src/plugins/trivia/domain/buildGameSpecs.ts`), so those
runs have the tool without an `attach_integration` step; a new image-search plugin is added to that list.

## Argument contract

Each image-search tool SHALL accept at minimum either:

- `query: string` (non-empty, ≤ 200 characters) — the subject hint; or
- structured subject arguments its description documents (e.g. `find_album`'s `artist` + `album`,
  with `vague_query` for an unknown title), each validated the same way (non-empty, ≤ 200 characters).

Reject empty/oversized subject arguments with a structured error (below).

Tools MAY accept additional optional args (e.g. `category`, `imageKind`). Trivia's prompt is agnostic
— it reads the tool's description to decide how to invoke it.

A tool MAY accept an optional `width` argument: an enum, declared in its input schema, of the image
sizes its source actually serves. A size the source cannot serve fails the call (argument validation,
or a structured `notFound` naming the allowed sizes), never a success at another size. Omitting `width`
means the plugin's default size. Slack has no field to shrink an image block — a small image renders at
its natural size and a large one is capped — so asking the source for a smaller rendition is the only
way to get a smaller image. Shipped examples: `find_movie` / `find_tv` / `find_person` (TMDB sizes,
per image type), `find_album` (250, 500, 1200) and `find_subject` (Wikimedia thumbnail steps 120, 250,
330, 500, 960, 1280).

## Return contract — multimodal data-mode result

On success, return a multimodal MCP tool result with **both** content blocks:

1. **An image content block** in the MCP `CallToolResult` shape — base64 bytes:

   ```ts
   { type: "image", data: "<base64>", mimeType: "image/<jpeg|png|webp|gif>" }
   ```

   Download the upstream image, base64-encode it (cap 5 MB; raster only — reject SVG), and return the
   bytes inline so Claude can SEE and inspect the picture.

   > **There is no URL-source mode.** The MCP tool-result content union expresses an image ONLY as
   > `{ type: "image", data, mimeType }`. `source: { type: "url" }` is the Anthropic Messages-API
   > shape, not a tool-result shape — it is not expressible here. (See `commons-image-search`
   > `design.md` Decision 1 and the repo precedent `src/tools/query/viewSlackImage.ts`.)

2. **A text content block** carrying metadata JSON:

   ```json
   {
     "source": "<plugin-name>",
     "subjectId": "<source-namespaced-id>",
     "title": "<canonical title>",
     "imageUrl": "<upstream HTTPS URL — always populated>",
     "license": "<license string, optional, may be 'unknown'>",
     "attribution": "<attribution string, optional>",
     "format": "data"
   }
   ```

   `imageUrl` MUST always be populated — trivia saves it as the question's `media.url`, and
   `post_questions` downloads it from there and uploads it to Slack (falling back to the `image`
   block's `image_url` when it can't), so `imageUrl` must be a public URL that a plain anonymous
   GET can fetch (the inline bytes are for Claude's inspection only). `format` is always `"data"`.

### Source-namespaced `subjectId`

Prefix `subjectId` with a stable source identifier so trivia's `find_previous_subjects` dedup works
without cross-source normalization. Examples:

- `commons:File:Eiffel_Tower.jpg` or `wikidata:Q243`
- `tmdb:m-550` / `tmdb:tv-1399` / `tmdb:p-287`
- `brave:<sha256-of-imageUrl, first 12 chars>` (generic search — URL hash, no native id)

Cross-namespace matching is NOT performed: `tmdb:m-550` and `wikidata:Q172241` are distinct keys even
if they name the same subject. Accepted tradeoff.

## Error contract

On failure, return a structured error result with a `kind` from this discriminated union:

```ts
{ kind: "notFound" | "rateLimit" | "network" | "tooLarge" | "unsupportedFormat" | "unknown" | "keyMissing",
  message: string }
```

- Reject empty/oversized subject arguments with a structured error (`notFound` is acceptable).
- Oversize (> byte cap) may be reported as `tooLarge` or `unsupportedFormat` — the shipped plugins
  use `unsupportedFormat`. Trivia treats every kind identically (re-roll), so the distinction is
  informational.
- `keyMissing` (unset API key) tells trivia the tool is unavailable for the run; the prompt tries the
  next available image-search tool.

## What the plugin owns

Each plugin handles its own: HTTP fetching + byte download, rate-limit / retry / backoff, license +
attribution extraction, API-key configuration. Trivia neither knows the list of installed plugins nor
routes between them — Claude inspects its tool list at runtime and picks per the rolled category.
