# commons-image-search

A keyless image-search plugin for visual trivia, backed by **Wikipedia REST** (`/page/summary`) and the **Wikimedia Commons API** (`imageinfo`). It exposes one MCP tool — `mcp__commons-image-search_search__find_subject(wikipedia_title)` — that the trivia visual-questions subflow discovers at runtime by the tool's **description** (it self-identifies as an image source that returns an inline image plus metadata; tool names are not matched).

## What it handles well

Canonical subjects that have their own English-Wikipedia article:

- Flags and country symbols
- World leaders, historical figures
- Landmarks and monuments
- Paintings and sculptures
- Currencies (notes/coins)
- Animals (when the species has a Wikipedia article)

## What it does NOT handle

- **Pop-culture / copyrighted subjects** (album covers, movie scenes, brand logos) — these hit copyright walls on Commons. Use a different image-search plugin (e.g. Brave Search Images) for the long tail.
- **Non-English subjects** — v1 queries `en.wikipedia.org` only.
- **SVG-only subjects** — the plugin always uses the rasterized `thumbnail.source` (PNG/JPEG), never the `originalimage.source` SVG master, so flags/coats-of-arms render in Slack. The rare case where even the thumbnail is SVG returns `unsupportedFormat`.

## Install

No API key, no configuration. Add `"commons-image-search"` to the `plugins` array in `data/config.json` and restart. The tool is in the on-demand `commons-image-search:search` group, which trivia's question and prep runs pre-attach, so they can call it directly; any other turn loads it with `attach_integration("commons-image-search:search")`.

## How it returns images

The tool downloads the thumbnail and returns it as a **data-mode** image content block (base64 `data` + `mimeType`) so Claude can inspect it inline, alongside a text block with `{ source, subjectId, title, imageUrl, license, attribution, format: "data" }`. `imageUrl` is preserved so trivia's `post_questions` file-upload hop can re-fetch the same thumbnail at post time. `subjectId` is `wikidata:Q<n>` when the article has a Wikidata QID, else `wikipedia:<slug>`.

## Thumbnail width

The optional `width` argument picks one of Wikimedia's standard thumbnail steps: `120`, `250`, `330`, `500`, `960` or `1280` pixels. Other widths are refused (the Wikimedia thumbnailer refuses them too). Omitted, the tool keeps the summary's own thumbnail, usually 330 px. The tool rewrites the `<n>px-` step of the thumbnail URL, so the downloaded bytes, `imageUrl` and the license lookup all use the resized thumbnail; `subjectId` does not change. When a width is asked for and the summary's image has no width step (a direct file rather than a thumbnail), the call returns `notFound`: retry without `width`.

## Wikimedia etiquette

Every request sets a descriptive `User-Agent` (`Clack-Trivia-Image-Search/1.0`) per the [Wikimedia User-Agent policy](https://meta.wikimedia.org/wiki/User-Agent_policy), times out after 5 s, and backs off on `429`/`503` (bounded jittered retry). The plugin is stateless — no cache, no persisted bytes; Wikimedia's CDN handles upstream caching.
