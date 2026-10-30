# Spec Delta

## MODIFIED Requirements

### Requirement: Fixed image sizes per content kind

Without a `width` argument, the plugin SHALL use these TMDB CDN sizes:

- Movie/TV still (backdrop) and poster: `w780`.
- Movie/TV logo: `w500`.
- Person profile: `h632`.

The plugin SHALL NOT use `original`, whatever `width` is.

#### Scenario: Backdrop fetched at w780

- **WHEN** `find_movie` or `find_tv` downloads its selected backdrop with no `width`
- **THEN** the URL uses the `w780` size segment (`https://image.tmdb.org/t/p/w780/<file_path>`)

#### Scenario: Logo fetched at w500

- **WHEN** `find_movie` is called with `type: "logo"` and no `width`
- **THEN** the URL uses the `w500` size segment

#### Scenario: Profile fetched at h632

- **WHEN** `find_person` downloads its profile image with no `width`
- **THEN** the URL uses the `h632` size segment

## ADDED Requirements

### Requirement: Optional width chooses among TMDB's documented sizes

`find_movie`, `find_tv` and `find_person` SHALL accept an optional `width` from the enum 92, 154, 185, 300, 342, 500, 780, 1280. A valid width SHALL select the CDN size `w<width>` for the image. Each image type SHALL accept only its documented widths: still 300, 780, 1280; poster 92, 154, 185, 342, 500, 780; logo 92, 154, 185, 300, 500; profile 185.

#### Scenario: Smaller poster

- **WHEN** `find_movie` is called with `type: "poster"` and `width: 185`
- **THEN** the image is downloaded from `https://image.tmdb.org/t/p/w185/<file_path>` and `imageUrl` is that URL

#### Scenario: Smaller headshot

- **WHEN** `find_person` is called with `width: 185`
- **THEN** the image is downloaded from `https://image.tmdb.org/t/p/w185/<profile_path>`

#### Scenario: Width outside the enum

- **WHEN** any of the three tools is called with `width: 256`
- **THEN** the call is refused by argument validation and no TMDB request is made

#### Scenario: Width not documented for the image type

- **WHEN** `find_movie` is called with `type: "still"` and `width: 342`
- **THEN** the tool returns `{ kind: "notFound" }` with a message naming the widths allowed for a still (300, 780, 1280)
- **AND** no TMDB request is made

#### Scenario: Width does not change the subject

- **WHEN** the same movie is found with `width: 300` and with no `width`
- **THEN** both results carry the same `subjectId`
