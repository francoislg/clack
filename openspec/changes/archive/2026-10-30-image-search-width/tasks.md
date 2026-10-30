# Tasks

## 1. TMDB width

- [x] 1.1 In `src/plugins/tmdb-image-search/tmdb.ts`, replace `IMAGE_TYPES[type].size` and `PROFILE_SIZE` with a per-type table (still, poster, logo, profile) holding the default size and the documented widths, plus the shared width enum (92, 154, 185, 300, 342, 500, 780, 1280). Add a function that resolves a type and an optional width to a CDN size, or to a refusal naming the allowed widths. Cover it in `tmdb.test.ts`: every default, every allowed width per type, and a refused combination. Verify with `npm run test:related -- src/plugins/tmdb-image-search/tmdb.ts`
- [x] 1.2 Add the optional `width` argument to `find_movie` / `find_tv` (`backdropTool.ts`) and `find_person` (`findPerson.ts`). Refuse a width the type doesn't allow with `notFound` before any search, and build `imageUrl` from the resolved size. List the allowed widths per type in the tool descriptions (English). Cover in `backdropTool.test.ts` / `findPerson.test.ts`: the width reaches the CDN URL, a refused width makes no search call, and `subjectId` doesn't depend on width. Verify with `npm run test:related -- src/plugins/tmdb-image-search/backdropTool.ts src/plugins/tmdb-image-search/findPerson.ts`
- [x] 1.3 Document `width` (the per-type table, and that Slack caps tall images) in `src/plugins/tmdb-image-search/README.md`. Verify the README's sizes match the table in `tmdb.ts`

## 2. Cover Art Archive width

- [x] 2.1 In `src/plugins/coverart-image-search/musicbrainz.ts`, give `frontCoverUrl` and `fetchFrontCover` a width typed as the 250 | 500 | 1200 enum, defaulting to 500. Cover each width's URL in `musicbrainz.test.ts`. Verify with `npm run test:related -- src/plugins/coverart-image-search/musicbrainz.ts`
- [x] 2.2 Add the optional `width` enum to `find_album` (`findAlbum.ts`) and pass it to the cover fetch. Cover in `findAlbum.test.ts`: the width reaches `fetchFrontCover`, `imageUrl` is `front-<width>`, and `subjectId` doesn't depend on width. Verify with `npm run test:related -- src/plugins/coverart-image-search/findAlbum.ts`
- [x] 2.3 Document `width` in `src/plugins/coverart-image-search/README.md`, including that any other suffix serves the full-size original. Verify the README lists exactly 250, 500 and 1200

## 3. Commons width (and the `wikipedia_title` argument)

- [x] 3.1 Keep the `find_subject` `query` → `wikipedia_title` rename already in `src/plugins/commons-image-search/` (`findSubject.ts`, `index.ts`, `README.md`, tests). Verify `findSubject.test.ts` and `plugin.test.ts` pass with `npm run test:related -- src/plugins/commons-image-search/findSubject.ts`
- [x] 3.2 In `src/plugins/commons-image-search/wikimedia.ts`, add a function that replaces the `<n>px-` step of a thumbnail URL with a given step and keeps its host and query string, or reports that the URL has no step. Cover in `wikimedia.test.ts`: a `thumb.wikimedia.org` URL with a `utm_` query, an `upload.wikimedia.org` URL, and a URL with no step. Check that `sourceFilenameFromThumbUrl` gives the same name before and after the rewrite. Verify with `npm run test:related -- src/plugins/commons-image-search/wikimedia.ts`
- [x] 3.3 Add the optional `width` enum (120, 250, 330, 500, 960, 1280) to `find_subject`. Use the rewritten URL for the download, the license lookup and `imageUrl`, and refuse with `notFound` before downloading when the URL has no step. Cover in `findSubject.test.ts`: the rewritten URL reaches `fetchImageBytes` and `imageUrl`, a no-step URL is refused without a download, and `subjectId` doesn't depend on width. Verify with `npm run test:related -- src/plugins/commons-image-search/findSubject.ts`
- [x] 3.4 Document `width` in `src/plugins/commons-image-search/README.md`. Verify it lists the six steps and says other widths are refused

## 4. Contract and verification

- [x] 4.1 In `docs/image-search-contract.md`, document the optional `width` argument (an enum of the sizes the source serves; a size it can't serve fails the call; omitted means the plugin's default) under the argument contract. Replace the line saying `post_questions` re-hosts `imageUrl` with what happens: trivia puts `imageUrl` straight into the Slack image block. Verify by reading the section against `src/plugins/trivia/prompts/scheduledPrompts.ts`
- [x] 4.2 Run `npm run check` (type-checks, lint, format, the full suite including the served-schemas and plugin-boundary guards) and verify it passes
- [ ] 4.3 Call each of the five tools (`find_movie`, `find_tv`, `find_person`, `find_album`, `find_subject`) with a small width against the live sources (TMDB needs a key) and verify each returned `imageUrl` loads at that width
- [x] 4.4 Run `openspec validate image-search-width --strict` and verify it passes
