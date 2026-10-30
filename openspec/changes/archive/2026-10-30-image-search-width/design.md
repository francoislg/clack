# Design

## Context

Each plugin builds its image URL from a fixed size today: TMDB from a per-type `size` in `IMAGE_TYPES` plus `PROFILE_SIZE` (`tmdb.ts`), Cover Art Archive from `frontCoverUrl` (`front-500`, `musicbrainz.ts`), and Commons from `thumbnail.source` as the page summary returns it (a 330px step). The returned `imageUrl` goes unchanged into the Slack image block, so the URL is the only size lever.

A spike against each live CDN (October 2026), cross-checked with each source's documentation:

| Source | Sizes served | Anything else |
|---|---|---|
| TMDB CDN | w45, w92, w154, w185, w300, w342, w400, w500, w780, w1280, h632, for every image type | 400 (e.g. `w256`, `h300`) |
| Cover Art Archive | `front-250`, `front-500`, `front-1200` (documented as the only sizes) | redirects to the full-size original (`front-256` returned a 13.9 MB 4000×4000 PNG) |
| Wikimedia thumbnails | steps 20, 40, 60, 120, 250, 330, 500, 960, 1280, 1920 (`$wgThumbnailSteps`) | 400 (e.g. `256px`, `300px`) |

Commons scales a small original up to any step without an error. In a Block Kit preview, Slack showed a w185 poster at its natural 185px and capped a w780 poster at about 266×400.

## Goals / Non-Goals

**Goals:**
- A caller sees the exact sizes a tool can serve, in its schema.
- A size the source cannot serve fails the call before any request.

**Non-Goals:**
- Resizing images ourselves.
- A shared width helper across plugins: each plugin owns its sizes (plugin rule 3).
- A configurable default width: the defaults stay in code.

## Decisions

**1. An enum of the source's sizes, not a free number snapped to the nearest size.** The spike shows no source serves arbitrary widths, so a free number would always be rewritten to something else, and Claude would not know what it got. An enum puts the real choices in the schema, and the MCP SDK's argument validation refuses anything else. Alternative considered: `width: number` snapped up to the next size. Rejected because the result would differ from the request without any failure.

**2. TMDB: one shared enum, refused per image type in the handler.** The schema lists 92, 154, 185, 300, 342, 500, 780, 1280 on all three tools. `tmdb.ts` keeps, per image type (still, poster, logo, profile), its default size and its documented widths, replacing `IMAGE_TYPES[type].size` and `PROFILE_SIZE`. The handler checks the width against the type before searching and returns `notFound` naming the allowed widths. Alternatives considered:
- One enum per type: impossible, because `find_movie`'s type is itself an argument.
- Accept every size the CDN serves: it does serve all of them for every type, but TMDB documents most of them for only some types, so those could vanish without notice.

`w45` (too small to be useful), `w400` (undocumented) and `h632` (the profile default, not a width) stay out of the enum.

**3. Cover Art: `frontCoverUrl(mbid, width)`.** The size goes from the argument to the probe URL, which is also the canonical `imageUrl`, so "the same album yields the same `imageUrl`" holds for each width. The enum is the only guard against the original-image fallback, so the URL builder takes the enum's type, not a number.

**4. Commons: rewrite the `<n>px-` step of `thumbnail.source`.** The summary URL already names the rendered file. Changing its last path segment's step keeps the host and query string, and still parses to the same source filename for the license lookup. Alternatives considered:
- `imageinfo` with `iiurlwidth`: it returns the right step URL, but it adds a request before the download and only reaches Commons-hosted files, while some summaries point at files hosted on the English Wikipedia.
- Capping the step at the original's width: unnecessary, because Commons scales up without an error.

A URL with no step (a direct file) cannot be resized, so a call with `width` is refused rather than served at another size.

**5. Refuse rather than fall back.** Every wrong width ends in a failed tool result (argument validation or a structured `notFound` naming the allowed values), never in a success at another size. That way Claude never reports a size it did not get.

## Risks / Trade-offs

- [A source drops a size, e.g. Wikimedia changes its step list] → the download fails with the plugin's existing `network`/`unknown` error, and the caller can retry without `width`. The spike table above records what was verified.
- [Claude picks a TMDB width the type doesn't allow] → one extra call; the error names the allowed widths, and the description lists them per type.
- [Slack caps tall images anyway] → for posters a smaller width mostly saves download size; stills and covers show the visible difference. This is documented in the READMEs.
