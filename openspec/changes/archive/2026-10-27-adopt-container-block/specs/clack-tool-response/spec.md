## MODIFIED Requirements

### Requirement: Claude-Authored Block Kit Responses

The `submit_response` tool SHALL accept a `blocks: Block[]` field where `Block` is a curated subset of Slack Block Kit types. Claude authors the response structure directly by selecting block types appropriate to the content. The curated subset is: `divider`, `header`, `section` (with optional `fields`), `context`, `image`, `markdown`, `card`, `carousel`, `container`. Blocks outside this subset SHALL be rejected at the tool boundary.

#### Scenario: structured actions render as actions blocks at delivery

- **WHEN** Claude calls `submit_response` with the structured `actions: Action[]` field
- **THEN** Clack renders the action buttons into Slack `actions` blocks at delivery time
- **AND** `actions` blocks SHALL NOT appear in the `blocks` array

#### Scenario: submit_response accepts a valid blocks array

- **WHEN** Claude calls `submit_response` with a `blocks` array containing one or more blocks of allowed types, each conforming to Slack's Block Kit schema
- **THEN** validation passes
- **AND** the blocks are prepared (markdown converted on section/context, markdown-block text passed through, card text fields converted, container subtitle and children converted) and delivered via the deliver callback

#### Scenario: submit_response rejects a disallowed block type

- **WHEN** Claude calls `submit_response` with a block whose `type` is not in the curated subset (e.g., `input`, `rich_text`, `file`, `video`, `alert`)
- **THEN** the tool returns a validation error naming the disallowed type and listing the allowed types (including `card`, `carousel` and `container`)
- **AND** the deliver callback is not called

#### Scenario: submit_response rejects a `table` block inside the blocks array

- **WHEN** Claude calls `submit_response` with a block of `type: "table"` inside the `blocks` array
- **THEN** the schema parse rejects the block as a disallowed type
- **AND** the error message identifies the offending block index and the disallowed type
- **AND** the deliver callback is not called
- **AND** tabular content SHALL NOT appear inside `blocks`; tables are authored via the top-level `table` parameter (see _Top-Level Table Parameter_)

#### Scenario: submit_response rejects an `actions` block in the blocks array

- **WHEN** Claude calls `submit_response` with a block of `type: "actions"` inside the `blocks` array
- **THEN** the tool returns a validation error explaining that action buttons are driven by the structured `actions` field on `submit_response`, not authored as `actions` blocks in `blocks`
- **AND** the error points Claude at the structured `actions: Action[]` field as the correct path
- **AND** the deliver callback is not called

#### Scenario: submit_response rejects an empty blocks array

- **WHEN** Claude calls `submit_response` with `blocks: []` without `skip_response: true`
- **THEN** the tool returns a validation error requiring at least one block

#### Scenario: submit_response with skip_response omits blocks entirely

- **WHEN** Claude calls `submit_response` with `skip_response: true` and no `blocks` field (or an empty array)
- **THEN** the tool accepts the call and records a skipped response
- **AND** the `blocks` field is not required for the skip path

#### Scenario: submit_response accepts a card block

- **WHEN** Claude calls `submit_response` with a `card` block carrying at least one of `hero_image`, `title`, `actions`, or `body` (and any combination of optional `icon`, `subtitle`)
- **THEN** validation passes
- **AND** the card is prepared (mrkdwn-conversion runs on `title`, `subtitle`, `body`) and delivered via the deliver callback

#### Scenario: submit_response accepts a carousel block

- **WHEN** Claude calls `submit_response` with a `carousel` block whose `elements` array contains 1 to 10 valid card blocks
- **THEN** validation passes
- **AND** the carousel and each child card are prepared (mrkdwn-conversion runs on each child card's text fields) and delivered via the deliver callback

#### Scenario: submit_response rejects a card with an inline `actions` field in v1

- **WHEN** Claude calls `submit_response` with a `card` block that has an `actions` field
- **THEN** the tool returns a validation error explaining that card-level actions are not supported in v1
- **AND** the error points Claude at the top-level `actions: Action[]` field on `submit_response` as the correct path
- **AND** the deliver callback is not called
- **AND** card-level interactive buttons are deferred; the top-level `actions: Action[]` field is the only path to interactive buttons

#### Scenario: submit_response accepts a container block

- **WHEN** Claude calls `submit_response` with a `container` block carrying a `title` and 1 to 10 valid `child_blocks`
- **THEN** validation passes
- **AND** the container is prepared and delivered via the deliver callback

## ADDED Requirements

### Requirement: Container Block Authoring Shape

A `container` block SHALL be authored with a required plain-string `title`, an optional mrkdwn `subtitle`, a required `child_blocks` array, and the optional Slack fields `is_collapsible`, `default_collapsed`, `width` (`narrow`, `standard`, `wide`, `full`) and `has_header_divider`. Clack SHALL deliver the title as a Slack `rich_text_title`, never as a `plain_text` `title`.

#### Scenario: Title is delivered as rich text

- **WHEN** Claude authors a container with `title: "🌍 Geography"`
- **THEN** the delivered block carries a `rich_text_title` whose text renders `🌍 Geography`
- **AND** the delivered block carries no `title` field

#### Scenario: Emoji shortcodes in the title render as emoji

- **WHEN** Claude authors a container with `title: ":rocket: Deploys"`
- **THEN** the delivered `rich_text_title` renders the rocket emoji followed by `Deploys`, not the literal text `:rocket:`

#### Scenario: Optional Slack fields pass through

- **WHEN** Claude authors a container with `is_collapsible: true`, `default_collapsed: true` and `width: "wide"`
- **THEN** the delivered block carries those three fields unchanged

#### Scenario: Header divider passes through on a non-collapsible container

- **WHEN** Claude authors a container without `is_collapsible` and with `has_header_divider: true`
- **THEN** the delivered block carries `has_header_divider: true`

#### Scenario: Inapplicable field combinations pass through as authored

- **WHEN** Claude authors `default_collapsed: true` without `is_collapsible`, or `has_header_divider: true` with `is_collapsible: true`
- **THEN** validation passes and the delivered block carries the fields as authored, leaving Slack to ignore the inapplicable one

### Requirement: Container Child Blocks

A container's `child_blocks` SHALL contain only `divider`, `header`, `section`, `context` and `image` blocks. A nested `container`, a `markdown`, `card`, `carousel`, `table` or `actions` child SHALL be rejected with an error naming the container index, the child index and the allowed child types.

#### Scenario: Nested container is rejected

- **WHEN** Claude authors a container whose `child_blocks` include another `container`
- **THEN** the tool returns a validation error naming the outer block index and the child index
- **AND** the deliver callback is not called

#### Scenario: Buttons inside a container are rejected

- **WHEN** Claude authors a container whose `child_blocks` include an `actions` block
- **THEN** the tool returns a validation error pointing Claude at the top-level `actions: Action[]` field
- **AND** the deliver callback is not called

#### Scenario: Markdown child is rejected

- **WHEN** Claude authors a container whose `child_blocks` include a `markdown` block
- **THEN** the tool returns a validation error suggesting a `section` with mrkdwn text instead
- **AND** the deliver callback is not called

### Requirement: Container Validation Limits

Validation SHALL reject a container whose `title` is empty or exceeds 150 characters, whose `subtitle` exceeds 150 characters, or whose `child_blocks` count is outside 1–10. Each child SHALL be validated against its own block limits. Errors SHALL name the container index, the field or child index, the current value and the limit.

#### Scenario: Empty title is rejected

- **WHEN** Claude authors a container as `blocks[2]` with `title: ""`
- **THEN** the tool returns a validation error naming `blocks[2].title` as empty
- **AND** the deliver callback is not called

#### Scenario: Title over the limit

- **WHEN** Claude authors a container whose title is 160 characters
- **THEN** the tool returns a validation error naming the container index and reporting 160 against the 150-character limit
- **AND** the deliver callback is not called

#### Scenario: Empty child_blocks is rejected

- **WHEN** Claude authors a container with `child_blocks: []`
- **THEN** the tool returns a validation error reporting 0 against the 1-child minimum
- **AND** the deliver callback is not called

#### Scenario: Subtitle over the limit

- **WHEN** Claude authors a container whose subtitle is 170 characters
- **THEN** the tool returns a validation error reporting 170 against the 150-character limit
- **AND** the deliver callback is not called

#### Scenario: Too many children is rejected

- **WHEN** Claude authors a container with 11 children
- **THEN** the tool returns a validation error reporting 11 against the 10-child limit
- **AND** the deliver callback is not called

#### Scenario: Oversized child section is rejected

- **WHEN** a container child section exceeds 3000 characters
- **THEN** the tool returns the same section-limit error a top-level section would get, with a path naming the container and the child index
- **AND** the deliver callback is not called

#### Scenario: Child limits apply inside a container

- **WHEN** a container child `header` exceeds the header text limit
- **THEN** the tool returns the same header-limit error a top-level header would get, with a path naming the container and the child index
- **AND** the deliver callback is not called

### Requirement: Container Preparation And Counting

Preparation SHALL convert markdown in a container's `subtitle` and in each child exactly as it does for the same block at the top level. The plain-text fallback SHALL include the container's title, subtitle and children's text. Each child SHALL count toward the 50-block message limit in addition to the container itself.

#### Scenario: Child section markdown is converted

- **WHEN** a container child section carries `**bold**` text
- **THEN** the delivered child section carries Slack mrkdwn `*bold*`

#### Scenario: Children count toward the block limit

- **WHEN** a message has 45 top-level blocks, one of which is a container with 6 children
- **THEN** validation counts 51 blocks and rejects the message with the 50-block limit

#### Scenario: Plain-text fallback includes container content

- **WHEN** a response consists of one container titled `Sources` with one child section
- **THEN** the message's plain-text fallback includes `Sources` and the child section's text
