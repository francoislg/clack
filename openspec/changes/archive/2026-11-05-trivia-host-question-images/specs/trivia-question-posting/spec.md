## ADDED Requirements

### Requirement: image-medium questions carry a Claude-built image block that post_questions hosts

For image-medium questions, the question-generation prompt SHALL build a Block Kit `image` block — `{ type: "image", image_url: <media.url>, alt_text: <media.altText> }` — directly into the `blocks` array it hands to `post_questions`, positioned immediately AFTER the question `card` block. `post_questions` SHALL keep the block in its supplied position and SHALL only replace its image source with the Slack-hosted file (`trivia-visual-questions`).

#### Scenario: Image+freeform block order

- **GIVEN** an image+freeform question
- **WHEN** it is posted
- **THEN** the message also carries the `[Answer]` button (action_id `plugin:trivia:freeform-answer:<questionId>`) appended by the existing freeform flow
- **AND** the per-question block order is `card` → `image` → … → `actions` (buttons)

#### Scenario: Card keeps its category title and prompt body, without attribution

- **WHEN** an image-medium question is posted
- **THEN** the card's `title` is still the category line and the card's `body` still carries the question prompt
- **AND** no attribution is shown at post time (it renders on reveal — see the visual-questions capability)

#### Scenario: Claude-built image block keeps its position

- **GIVEN** an image-medium question whose supplied `blocks` include an `image` block with `image_url` = `media.url`, placed after the card
- **WHEN** `post_questions` processes the item
- **THEN** the posted message contains exactly that one `image` block, in its supplied position with its `alt_text`, the message is posted exactly once, and `post_questions` adds no image block of its own

#### Scenario: post_questions does not inject an image block

- **WHEN** `post_questions` processes any item — image-medium or text-medium
- **THEN** it posts the supplied blocks (plus the appended answer buttons) and never injects an `image` block; an image-medium question whose blocks omit the image block is posted without one (no compensation)

## REMOVED Requirements

### Requirement: image-medium questions carry a Claude-built image block

**Reason**: It said Slack fetches `media.url` directly. `post_questions` now hosts the image on Slack; "image-medium questions carry a Claude-built image block that post_questions hosts" replaces it with the same scenarios.

**Migration**: None. The prompt still builds the block from `media.url`.

### Requirement: post_questions never re-hosts images

**Reason**: `post_questions` now downloads each image and uploads it to Slack unshared ("post_questions hosts question images on Slack" in `trivia-visual-questions`). It still never injects or moves an image block and never sets `channel_id`.

**Migration**: None. Questions already posted keep their upstream `image_url`.
