# Proposal

## Why

Image-search results land in Slack image blocks at whatever size the source served, and Slack has no field to shrink an image: a small image renders at its natural size, a large one is capped. The only lever for a smaller image (around 256px) is to ask the source for a smaller rendition. Every source serves a fixed set of sizes and refuses (or silently substitutes the original for) anything else, so the choice has to be among those sizes.

## What Changes

- `find_movie`, `find_tv` and `find_person` (TMDB) gain an optional `width` argument: an enum of the TMDB CDN widths (92, 154, 185, 300, 342, 500, 780, 1280). A width outside the documented sizes for the requested image type (still, poster, logo, profile) is refused before any request, with an error naming the allowed widths.
- `find_album` (Cover Art Archive) gains an optional `width`: 250, 500 or 1200.
- `find_subject` (Wikimedia Commons) gains an optional `width`: 120, 250, 330, 500, 960 or 1280, applied to the thumbnail's width step. A thumbnail URL that has no width step is refused when a width is asked for.
- Without `width`, every tool serves the size it serves today.
- `find_subject`'s subject argument is `wikipedia_title` (an exact English Wikipedia article title), and its description says it opens that one article and does not search.
- The image-search contract (`docs/image-search-contract.md`) documents the optional `width` argument and states that trivia puts `imageUrl` straight into the Slack image block.
- Brave (`find_image`) and Gemini image generation get no `width`: neither has sizes to choose from.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tmdb-image-search`: the fixed-size requirement becomes per-type default sizes plus an optional, type-checked `width`.
- `coverart-image-search`: the cover URL's size variant follows an optional `width`.
- `commons-image-search`: the tool takes `wikipedia_title`, and the thumbnail's width step follows an optional `width`.

## Impact

- Code: `src/plugins/tmdb-image-search/` (`tmdb.ts`, `backdropTool.ts`, `findPerson.ts`), `src/plugins/coverart-image-search/` (`musicbrainz.ts`, `findAlbum.ts`), `src/plugins/commons-image-search/` (`findSubject.ts`, `wikimedia.ts`), with their tests.
- Docs: each of the three plugins' `README.md`, and `docs/image-search-contract.md`.
- `subjectId` does not depend on `width`, so trivia's duplicate detection is unchanged. Trivia, `submit_response` and the image block take the returned `imageUrl` as they do today.
- No new dependencies, configuration, or Slack scopes.
