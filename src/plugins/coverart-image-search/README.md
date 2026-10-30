# coverart-image-search

Album-cover image source for visual trivia, backed by **MusicBrainz** (release-group search) +
the **Cover Art Archive** (front-cover images). Exposes one MCP tool, `find_album(artist, album, vague_query, width)`, in the
on-demand `coverart-image-search:search` group (`mcp__coverart-image-search_search__find_album`),
pre-attached by trivia's question and prep runs. Trivia discovers it
by DESCRIPTION — a keyless album-cover source, good for "what album is this cover?".

## Why this source

- **Keyless.** No API key, no signup, no configuration — add `"coverart-image-search"` to the
  `plugins` array in `data/config.json` and restart.
- **Canonical.** MusicBrainz is the open music-metadata database; the Cover Art Archive serves
  the cover for a release-group MBID. `subjectId` is `coverart:rg-<mbid>` — stable and
  dedup-friendly for `find_previous_subjects`.
- **Cover art only.** Musician/band photos come from the `commons-image-search` plugin — this
  plugin does not attempt artist photos (the Cover Art Archive has none).

## Resolution

1. Search MusicBrainz release-groups (album-as-work granularity). When `album` is given, the
   search is fielded (`releasegroup:"…" AND primarytype:album AND artist:"…"`, Lucene special
   characters escaped); otherwise it is free text from `vague_query`, meant only for an
   unknown title (free text ranks tribute albums first). Results with no secondary type
   (studio albums) are ranked ahead of compilations and live albums.
2. For each of the top candidates (budget: 3), probe the CAA `front-<width>` cover; a 404 (no
   cover art) advances to the next candidate.
3. Download the first cover found (5 MB cap, SVG/non-image rejected) and return it inline
   (data-mode image block) with metadata (`title: "<artist> – <album>"`, `imageUrl`, license,
   attribution).

No cover within the budget, or zero MusicBrainz results → a structured `notFound` error and
trivia re-rolls. All failures are structured errors (`notFound` / `rateLimit` / `network` /
`unsupportedFormat` / `unknown`); the plugin is keyless so there is no `keyMissing` path.

## Cover width

`width` picks the cover size in pixels: `250`, `500` (default) or `1200` — exactly these. They
are the only thumbnail sizes the Cover Art Archive serves; any other size suffix makes the archive
serve the full-size original instead (a `front-256` request returned a 13.9 MB 4000×4000 PNG),
which is why only these three are accepted. The width changes `imageUrl` but not `subjectId`.

## Licensing posture

The Cover Art Archive hosts **copyrighted album artwork** (uploaded under promotional/fair-use
terms), not CC/PD. The plugin sets `license: "unknown"` and `attribution: "via Cover Art
Archive"`; the trivia reveal renders `📷 Image: via Cover Art Archive`. Re-hosting a cover into a
private workspace with attribution on reveal is a deliberate internal-trivia judgment call — the
same posture as the retired Brave plugin. If your deployment needs a stricter licensing bar, use
the Commons plugin only.

## Etiquette

MusicBrainz and the CAA are keyless but expect a descriptive `User-Agent` (set on every request)
and ≤ 1 req/sec sustained — trivia cadence is far below this. 429/503 responses get bounded
jittered retry-with-backoff, then surface as a `rateLimit` error. A request that throws (network
failure) is retried once, and the resulting `network` error carries the underlying cause code.

## Album-cover spoilers

Many covers print the artist and album title, which spoils a "guess the album" question. There is
no textless filter — mitigation is prompt-layer: trivia's image-inspection gate rejects an image
whose visible text gives away the answer and re-rolls, and prefers iconic textless covers (Dark
Side of the Moon, Abbey Road, Nevermind). Not a plugin concern.
