# Spec Delta

## MODIFIED Requirements

### Requirement: Two-hop resolution — MusicBrainz release-group then Cover Art Archive

`find_album` SHALL search MusicBrainz `release-group` for the query, then iterate the returned release-groups in rank order, fetching each one's Cover Art Archive front cover and selecting the first that returns an image. It SHALL attempt the CAA fetch on at most the first 3 candidate release-groups, and SHALL return `{ kind: "notFound" }` when none in that budget yields a cover or when MusicBrainz returns zero release-groups.

#### Scenario: Request URLs

- **WHEN** `find_album` resolves a query
- **THEN** the search request is `https://musicbrainz.org/ws/2/release-group/?query=<enc>&fmt=json&limit=25`
- **AND** each candidate's cover fetch is `https://coverartarchive.org/release-group/<mbid>/front-<size>`, where `<size>` is the requested `width`, or `500` when none is given

#### Scenario: Top release-group has a cover

- **GIVEN** `find_album("Dark Side of the Moon")` and MusicBrainz's top release-group is MBID `abc` with a CAA front cover
- **WHEN** the tool resolves
- **THEN** it downloads `https://coverartarchive.org/release-group/abc/front-500` and `subjectId` is `coverart:rg-abc`

#### Scenario: Top release-group lacks a cover — next candidate used

- **GIVEN** MusicBrainz's top release-group (MBID `a`) returns CAA 404 and the 2nd (MBID `b`) has a cover
- **WHEN** `find_album` iterates
- **THEN** the 2nd is selected; `subjectId` is `coverart:rg-b` (a release-group with no cover art, CAA 404, makes the plugin advance to the next candidate)

#### Scenario: No cover within the budget — notFound

- **GIVEN** the first 3 release-groups all return CAA 404
- **THEN** the tool returns `{ kind: "notFound", message: "<descriptive>" }`

#### Scenario: Zero MusicBrainz results — notFound

- **GIVEN** MusicBrainz returns `{ "release-groups": [] }`
- **THEN** the tool returns `{ kind: "notFound", message: "<descriptive>" }`

### Requirement: Multimodal data-mode return per the visual-questions contract

On success, `find_album` SHALL return a multimodal MCP tool result containing an **image content block** in data mode and a **text content block** with JSON metadata. `imageUrl` SHALL be the canonical CAA cover URL (`https://coverartarchive.org/release-group/<mbid>/front-<size>` — NOT the post-redirect target) whose bytes are in the data block. The plugin SHALL NOT use URL-mode image content blocks.

#### Scenario: Content block shapes

- **WHEN** `find_album` succeeds
- **THEN** the image block is `{ "type": "image", "data": "<base64 of the downloaded CAA cover>", "mimeType": "image/<jpeg|png|webp>" }` (MIME from `Content-Type`, fallback to the URL extension)
- **AND** the text block is `{ "source": "coverart", "subjectId": "coverart:rg-<mbid>", "title": "<artist> – <album>", "imageUrl": "<CAA cover URL>", "license": "unknown", "attribution": "via Cover Art Archive", "format": "data" }`

#### Scenario: Same album yields the same imageUrl

- **GIVEN** the CAA cover URL redirects to another location
- **WHEN** `find_album` resolves the same album twice with the same `width`
- **THEN** both results carry the same canonical `imageUrl`, not the post-redirect target

#### Scenario: Successful album lookup is multimodal

- **GIVEN** `find_album("Pink Floyd Dark Side of the Moon")` resolves release-group MBID `abc`, artist credit "Pink Floyd", title "The Dark Side of the Moon", with a CAA cover
- **WHEN** the tool returns
- **THEN** the result has a data-mode image block (base64 of the `front-500` cover) and a text block with `source: "coverart"`, `subjectId: "coverart:rg-abc"`, `title: "Pink Floyd – The Dark Side of the Moon"`, `imageUrl` the CAA cover URL, `license: "unknown"`, `attribution: "via Cover Art Archive"`, `format: "data"`

## ADDED Requirements

### Requirement: Optional width chooses a Cover Art Archive thumbnail size

`find_album` SHALL accept an optional `width` from the enum 250, 500, 1200, the only thumbnail sizes the Cover Art Archive serves. The cover fetch, download and `imageUrl` SHALL use `front-<width>`. The plugin SHALL never build any other size suffix, because the archive answers an unknown suffix with the full-size original.

#### Scenario: Small cover

- **WHEN** `find_album` is called with `artist: "Nirvana"`, `album: "Nevermind"` and `width: 250`
- **THEN** the cover is downloaded from `https://coverartarchive.org/release-group/<mbid>/front-250` and `imageUrl` is that URL

#### Scenario: Width outside the enum

- **WHEN** `find_album` is called with `width: 256`
- **THEN** the call is refused by argument validation and no MusicBrainz or Cover Art Archive request is made

#### Scenario: Width does not change the subject

- **WHEN** the same album is found with `width: 250` and with no `width`
- **THEN** both results carry the same `subjectId`
