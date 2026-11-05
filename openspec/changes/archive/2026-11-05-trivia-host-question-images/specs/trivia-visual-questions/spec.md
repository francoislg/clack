## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Image block built from media.url without Slack re-hosting

**Reason**: `post_questions` now hosts each image block on Slack, so Slack never fetches the upstream host on a post or repaint.

**Migration**: None. The question-generation prompt still builds the `image` block from `media.url`; `post_questions` rewrites its source. Questions already posted keep their upstream `image_url` in `postedBlocks`.
