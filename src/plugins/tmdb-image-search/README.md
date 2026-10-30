# tmdb-image-search

Movie / TV / actor image source for visual trivia, backed by **TMDB** (The Movie Database).
Exposes three MCP tools in the on-demand `tmdb-image-search:search` group (pre-attached by
trivia's question and prep runs), discovered by trivia by DESCRIPTION (not name):

- `find_movie(title, year?, type?, index?, width?)` (`mcp__tmdb-image-search_search__find_movie`) —
  Movies category. Returns a **textless backdrop** (scene still) by default.
- `find_tv(title, year?, type?, index?, width?)` (`mcp__tmdb-image-search_search__find_tv`) — TV Series
  category, incl. animated series (anime/cartoons are TV on TMDB). Same options as `find_movie`.
- `find_person(query, knownFor?, width?)` (`mcp__tmdb-image-search_search__find_person`) — Actors
  category (also actresses, filmmakers, crew). Returns a **profile headshot**.

Options:

- `year` — release year for a movie, first-air year for a series, sent to TMDB as
  `primary_release_year` / `first_air_date_year`. TMDB matches its search against titles only, so
  "Dune 2021" as a `title` finds nothing: a trailing year ("Dune 2021", "Dune (2021)") is moved
  into `year`, and when that search is empty the whole title is retried ("Blade Runner 2049").
- `type` — `still` (default), `poster` or `logo`. Posters and logos show the title.
- `index` — 1–5, the n-th best-voted image of the title, for a different image of the same
  title. Asking past the number of images returns `notFound` naming how many there are.
- `knownFor` — keeps only people whose TMDB `known_for_department` matches (`Acting`,
  `Directing`, `Writing`, …), so a namesake from another field is skipped.
- `width` — image width in pixels, fetched as the CDN's `w<width>` size. Omitted, each type
  uses its default. A width the type doesn't allow is refused with `notFound` naming the allowed
  widths (before any search):

  | Type                    | Default | Allowed widths              |
  | ----------------------- | ------- | --------------------------- |
  | `still`                 | `w780`  | 300, 780, 1280              |
  | `poster`                | `w780`  | 92, 154, 185, 342, 500, 780 |
  | `logo`                  | `w500`  | 92, 154, 185, 300, 500      |
  | profile (`find_person`) | `h632`  | 185                         |

  Slack caps the displayed height of tall images (a `w780` poster shows at about 266×400), so a
  smaller width mostly saves download size for posters; stills show the difference.

## Setup (free API token)

1. Sign up at https://www.themoviedb.org/signup and confirm your email.
2. Settings → API → request access (instant approval for personal use).
3. Copy the **API Read Access Token** (the long v4 JWT — NOT the short v3 "API Key").
4. Add `TMDB_READ_TOKEN=<token>` to the plugin's secrets file, `<secure>/plugins/tmdb-image-search/.env`.
5. Add `"tmdb-image-search"` to the `plugins` array in `data/config.json` and restart.

Without the token the plugin still loads; every tool call returns a structured `keyMissing`
error and trivia's visual subflow silently falls through to another source or to text.

The token is sent as `Authorization: Bearer <token>` on every request (search, `/images`, and
CDN download) — it never appears in URLs or logs.

## Stills never fall back to a poster

Trivia's movie/TV questions are "guess the title/series". A **poster prints the title** — it
would hand the player the answer — so a `still` request never returns one, not even as a
fallback. It resolves `/{movie|tv}/{id}/images?include_image_language=null`, which yields only
backdrops with **no language tag**: textless scene stills. Posters and logos are read with
`include_image_language=en,null`. Images are ranked by community `vote_average` (ties → array
order), SVG files dropped (the CDN serves them as SVG at every size). For the best still only,
when `/images` lists none, the search result's own language-agnostic `backdrop_path` is an
acceptable secondary candidate. Nothing of the requested type within the candidate budget (top
3 results) → a structured `notFound` and trivia re-rolls — better to skip than to spoil. People
are exempt (a headshot reveals nothing), so `find_person` uses the search result's
`profile_path` directly.

Image sizes come from the per-type table under `width`; `original` is never used, since it is
multi-MB and risks the 5 MB image cap.

## Attribution & licensing posture

TMDB's terms require attribution ("This product uses the TMDB API but is not endorsed or
certified by TMDB") and restrict usage to **non-commercial** (CC BY-NC 4.0 posture). Every
successful result carries the literal constants `attribution: "Data and images via TMDB
(themoviedb.org)"` and `license: "CC BY-NC 4.0"`; the trivia reveal renders
`📷 Image: Data and images via TMDB (themoviedb.org) · CC BY-NC 4.0`, satisfying the
attribution requirement. Enabling this plugin in a commercial deployment is a deliberate admin
call — internal-workspace trivia satisfies the non-commercial posture.

## Rate limits & errors

TMDB's free tier allows roughly 50 req/sec — far above trivia cadence (each lookup is at most
search + ≤3 `/images` probes + one CDN download). 429/5xx responses get one bounded jittered
retry, then surface as structured `rateLimit`/`network` errors. All failure modes are structured
(`keyMissing` / `notFound` / `rateLimit` / `network` / `tooLarge` / `unsupportedFormat` /
`unknown`); the tools never throw. Stateless — no caching, no config knobs.
