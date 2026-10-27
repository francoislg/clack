# clack-tool-response Specification

## Purpose

The `submit_response` MCP tool contract defining how Claude structures user-facing responses with typed sections and interactive actions, rendered as Slack Block Kit messages.

## Requirements

### Requirement: Required Tools Gate on submit_response

The `submit_response` tool SHALL refuse delivery when the current session was configured with one or more `requiredTools` and any of them has not been recorded as called at least once during the run. Required tools are identified by their full MCP-visible name (e.g., `mcp__trivia__submit_answers`). A tool counts as "called" as soon as it appears in the session's `ToolCallRecorder` history, regardless of whether that call succeeded or returned an error.

#### Scenario: No required tools configured

- **WHEN** `submit_response` is called and the session context has no `requiredTools` (undefined or empty array)
- **THEN** the gate is bypassed
- **AND** the tool proceeds with its existing validation (staged intents, block validation, `post_to` dedup, etc.)

#### Scenario: All required tools were called

- **GIVEN** the session was configured with `requiredTools: ["mcp__trivia__submit_answers"]`
- **AND** the tool-call recorder history contains at least one entry with `tool === "mcp__trivia__submit_answers"`
- **WHEN** Claude calls `submit_response`
- **THEN** the gate passes
- **AND** the tool proceeds with its existing validation and delivery

#### Scenario: A required tool was not called

- **GIVEN** the session was configured with `requiredTools: ["mcp__trivia__submit_answers"]`
- **AND** the tool-call recorder history contains no entry with `tool === "mcp__trivia__submit_answers"`
- **WHEN** Claude calls `submit_response`
- **THEN** the tool returns an error result describing the missing tool(s) by exact name (e.g., `"Cannot submit response yet. The following required tool(s) have not been called during this run: mcp__trivia__submit_answers. Call them before submitting."`)
- **AND** does NOT call the deliver callback
- **AND** does NOT record the response as delivered in `responseCapture`
- **AND** the error is recorded via `recordError` so it appears in the tool-call history

#### Scenario: Multiple required tools — some missing

- **GIVEN** the session was configured with `requiredTools: ["mcp__trivia__submit_answers", "mcp__trivia__save_question"]`
- **AND** only `mcp__trivia__submit_answers` appears in the recorder history
- **WHEN** Claude calls `submit_response`
- **THEN** the error result lists only the missing tool name(s) (e.g., `mcp__trivia__save_question`)
- **AND** does not mention tools that were already called

#### Scenario: Required tool was called and returned an error

- **GIVEN** the session was configured with `requiredTools: ["mcp__trivia__submit_answers"]`
- **AND** the recorder contains an entry for `mcp__trivia__submit_answers` whose result is an error
- **WHEN** Claude calls `submit_response`
- **THEN** the gate passes (the tool was called, which is the sole requirement)
- **AND** the tool proceeds with its existing validation and delivery

#### Scenario: Gate runs before skip-response validation

- **WHEN** `submit_response` is called with `skip_response: true` and the session has unmet `requiredTools`
- **THEN** the gate blocks delivery regardless of skip mode
- **AND** the error returned identifies the missing required tool(s)

### Requirement: Required Tools Supplied via Session Context

The `requiredTools` list SHALL be provided per-session through the processing context pipeline (`ProcessMessageParams` → `ProcessingContext` → `QueryToolContext`), threaded into `SubmitResponseDeps`. It is not global state and not plugin-owned.

#### Scenario: Cron trigger populates required tools

- **WHEN** a cron job with `requiredTools: ["mcp__trivia__submit_answers"]` fires
- **THEN** the scheduler passes that list into `processMessage` as `ProcessMessageParams.requiredTools`
- **AND** the list flows through to the `submit_response` tool's gating logic for that session

#### Scenario: Non-cron triggers pass the field through unchanged

- **WHEN** a DM, mention, reaction, or auto-respond trigger invokes `processMessage` without supplying `requiredTools`
- **THEN** the field remains undefined
- **AND** the gate is bypassed for that session

#### Scenario: Unknown tool name in requiredTools is diagnosable

- **GIVEN** a session is configured with `requiredTools: ["mcp__typo__notatool"]`
- **AND** no tool with that name exists in the session's available tools
- **WHEN** query tool assembly detects the mismatch
- **THEN** the system logs a warning identifying the unknown required tool name
- **AND** the session still runs (assembly does not fail)
- **AND** the gate will block `submit_response` indefinitely for this session — the unknown tool cannot be called, so the gate cannot be satisfied
- **AND** each `submit_response` attempt returns the gate error listing the unknown tool name, which surfaces the misconfiguration via Claude's error feedback and via the operator-visible warning log

### Requirement: submit_response Tool

The system SHALL provide a `submit_response` MCP tool that defines the user-facing response with structured content and actions, and delivers it to Slack. The tool also supports a `skip_response` mode that declines to answer. The tool optionally accepts emoji reactions to add to the posted message. The tool optionally accepts a `suppress_unfurls: boolean` field; when `true`, the delivered message disables Slack's link and media unfurling.

#### Scenario: Basic response with sections

- **WHEN** Claude calls `submit_response` with a sections array
- **THEN** each section contains an optional `title` (string) and a required `body` (string, markdown)
- **AND** the tool validates the rendered blocks
- **AND** the tool delivers the response to Slack via the injected deliver callback
- **AND** captures the payload for session persistence
- **AND** returns a delivery confirmation to Claude

#### Scenario: Response with reactions

- **WHEN** Claude calls `submit_response` with a `reactions` array of emoji names
- **AND** the response is delivered successfully
- **THEN** the delivery layer adds each emoji as a reaction on the posted response message
- **AND** reactions are added in parallel after delivery

#### Scenario: Reaction with invalid emoji

- **WHEN** a reaction emoji name is invalid or does not exist
- **THEN** the system logs a warning
- **AND** the overall response delivery is NOT affected
- **AND** other valid reactions in the array are still added

#### Scenario: Reaction already added

- **WHEN** a reaction emoji was already added to the message (e.g., duplicate in the array)
- **THEN** the system silently ignores the `already_reacted` error

#### Scenario: Reactions without delivery

- **WHEN** Claude calls `submit_response` with `reactions` but no `deliver` callback is configured
- **THEN** the reactions are ignored (no Slack client to add them)
- **AND** the response is captured normally

#### Scenario: Delivery returns message timestamp

- **WHEN** the delivery callback posts a message to Slack
- **THEN** the delivery result includes the posted message's `ts` field
- **AND** the `ts` is used by the delivery layer to target reactions

#### Scenario: Response with suppress_unfurls true

- **WHEN** Claude calls `submit_response` with `suppress_unfurls: true`
- **THEN** the deliver callback is invoked with `suppressUnfurls: true`
- **AND** the underlying `chat.postMessage` call contains `unfurl_links: false` and `unfurl_media: false`
- **AND** the response is captured and persisted as today

#### Scenario: Response without suppress_unfurls

- **WHEN** Claude calls `submit_response` without `suppress_unfurls` (or with `false`)
- **THEN** the deliver callback is invoked without `suppressUnfurls` (or with `false`)
- **AND** the underlying `chat.postMessage` call does NOT include `unfurl_links` or `unfurl_media`
- **AND** Slack applies its default unfurling

### Requirement: Send to Thread Action Type

The system SHALL support a `post_to` action type (renamed from `send_to_thread`) that posts specific content to a channel or thread. Each button carries its own content, persisted at creation time.

#### Scenario: post_to action with content

- **WHEN** Claude calls `submit_response` with `{ type: "post_to", content: "<text>" }` and optional `label`
- **THEN** the system persists the `content` as a dedicated entry in session snapshots keyed by a unique ID
- **AND** if `auto` is not `true`, the Slack UI renders a primary-styled button (default label: "Post to thread")
- **AND** the button value encodes the session ID and the content entry ID

#### Scenario: post_to content is required

- **WHEN** Claude calls `submit_response` with a `post_to` action that omits `content`
- **THEN** the tool returns a validation error indicating `content` is required
- **AND** delivery is NOT attempted

#### Scenario: Multiple post_to buttons with different content

- **WHEN** Claude calls `submit_response` with multiple `post_to` actions, each with distinct `content`
- **THEN** each action gets its own persisted content entry with a unique ID
- **AND** clicking any button posts only that button's content, not the full response

#### Scenario: post_to action rendering

- **WHEN** a response includes a `post_to` action without `auto: true`
- **THEN** the button is rendered with action_id `clack_post_to`
- **AND** the button value encodes the session ID and content entry ID

#### Scenario: post_to with auto true is not rendered as button

- **WHEN** a response includes a `post_to` action with `auto: true`
- **THEN** the action is NOT rendered as a button
- **AND** the action is handled by auto-execute after delivery

#### Scenario: Backward compatibility with send_to_thread action ID

- **WHEN** a user clicks a button with the legacy `clack_dm_send_to_thread` action ID
- **THEN** the system handles it identically to `clack_post_to`

### Requirement: Continuation Action Types

The system SHALL support continuation actions that resume the conversation with new user input.

#### Scenario: Followup action

- **WHEN** `submit_response` includes `{ type: "followup", label: "<text>", prompt: "<question>" }`
- **THEN** the Slack UI renders a button with the provided label
- **AND** clicking re-invokes Claude with the `prompt` as a new question in the session

#### Scenario: Choice action

- **WHEN** `submit_response` includes one or more `{ type: "choice", label: "<text>", value: "<value>" }` actions with optional `description`
- **THEN** the Slack UI renders each choice as a button with the label and optional description subtitle
- **AND** clicking injects "The user chose: {value}" into the conversation
- **AND** re-invokes Claude to continue from where it left off

#### Scenario: Multiple choices in one response

- **WHEN** `submit_response` includes multiple choice actions
- **THEN** all choice buttons are rendered in the actions row
- **AND** only one choice can be selected (clicking any choice dismisses the message and continues)

### Requirement: Change Thread Follow-Up Action Types

The system SHALL support follow-up actions in change thread contexts.

#### Scenario: Review action with ref and optional auto

- **WHEN** `submit_response` includes `{ type: "review", ref: "<id>" }` with optional `auto`
- **THEN** if `auto` is `true`, the system auto-executes the review workflow after posting
- **AND** if `auto` is not `true`, the Slack UI renders a button for user confirmation

#### Scenario: Merge action with ref and optional auto

- **WHEN** `submit_response` includes `{ type: "merge", ref: "<id>" }` with optional `auto`
- **THEN** if `auto` is `true`, the system auto-executes the merge workflow after posting
- **AND** if `auto` is not `true`, the Slack UI renders a primary-styled button for user confirmation

#### Scenario: Update action with ref and optional auto

- **WHEN** `submit_response` includes `{ type: "update", ref: "<id>" }` with optional `auto`
- **THEN** if `auto` is `true`, the system auto-executes the update workflow after posting
- **AND** if `auto` is not `true`, the Slack UI renders a button for user confirmation

#### Scenario: Close action with ref and optional auto

- **WHEN** `submit_response` includes `{ type: "close", ref: "<id>" }` with optional `auto`
- **THEN** if `auto` is `true`, the system auto-executes the close workflow after posting
- **AND** if `auto` is not `true`, the Slack UI renders a danger-styled button for user confirmation

### Requirement: Image Block Source — Public URL or Slack File Reference

A curated `image` block SHALL carry a non-empty `alt_text` and **exactly one** image source: either `image_url` (a publicly fetchable URL that Slack's image proxy retrieves) or `slack_file` (a reference to a Slack-owned file, rendered without a public URL). `slack_file` SHALL carry **exactly one** of `id` (the Slack file id) or `url` (the file's `url_private` or `permalink`).

#### Scenario: slack_file renders a private Slack file inline

- **GIVEN** a private/unshared Slack file, for example the handle returned by `generate_image`
- **WHEN** Claude references it through an `image` block's `slack_file` source
- **THEN** the file renders inline in `submit_response`, `post_to`, and `deliver_to` messages

#### Scenario: image block with a public image_url accepted

- **WHEN** an `image` block carries a non-empty `image_url` and `alt_text` and no `slack_file`
- **THEN** validation passes

#### Scenario: image block with slack_file id accepted

- **WHEN** an `image` block carries `slack_file: { id }` (non-empty) and `alt_text` and no `image_url`
- **THEN** validation passes

#### Scenario: image block with slack_file url accepted

- **WHEN** an `image` block carries `slack_file: { url }` (a `url_private`/`permalink`) and `alt_text` and no `image_url`
- **THEN** validation passes

#### Scenario: image block with both image_url and slack_file rejected

- **WHEN** an `image` block carries both `image_url` and `slack_file`
- **THEN** the tool returns a validation error naming the block index and stating that exactly one of `image_url` or `slack_file` is allowed

#### Scenario: image block with neither image_url nor slack_file rejected

- **WHEN** an `image` block carries neither `image_url` nor `slack_file`
- **THEN** the tool returns a validation error naming the block index and stating that the block needs either `image_url` or `slack_file`

#### Scenario: slack_file with both id and url rejected

- **WHEN** an `image` block's `slack_file` carries both `id` and `url`
- **THEN** the tool returns a validation error naming the block index and stating that `slack_file` needs exactly one of `id` or `url`

#### Scenario: slack_file with neither id nor url rejected

- **WHEN** an `image` block's `slack_file` carries neither `id` nor `url`
- **THEN** the tool returns a validation error naming the block index and stating that `slack_file` needs exactly one of `id` or `url`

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

### Requirement: Centralized Block Validation With Friendly Errors

The `submit_response` tool SHALL validate every block against per-type Slack Block Kit limits before delivery. Validation errors SHALL identify the failing field, current measurement, and applicable limit in a form Claude can act on to correct and retry.

#### Scenario: header text exceeds 150 chars

- **WHEN** a `header` block's `text.text` exceeds 150 characters
- **THEN** the tool returns a validation error naming the block index, field (`text.text`), current length, and the 150-char limit
- **AND** does not call the deliver callback

#### Scenario: context block has too many elements

- **WHEN** a `context` block has more than 10 elements
- **THEN** the tool returns a validation error naming the block index, element count, and the 10-element limit

#### Scenario: context element text exceeds 200 visible chars

- **WHEN** a `context` element's visible `text` exceeds 200 characters, where, in a `mrkdwn` element, a Slack `<url|label>` or markdown `[label](url)` link counts as its label only (a `plain_text` element is measured as written)
- **THEN** the tool returns a validation error naming the block index, element index, current visible length, and the 200-char limit

#### Scenario: a link's URL does not count toward the context limit

- **WHEN** a `mrkdwn` `context` element's text is over 200 characters only because of a link URL, and its visible text is at most 200 characters
- **THEN** the element passes validation

#### Scenario: section text is split by prepareBlocks before validation

- **GIVEN** Claude submits a `section` block whose `text.text` exceeds 3000 characters
- **WHEN** the tool processes the blocks
- **THEN** `prepareBlocks` splits the oversize text into multiple section blocks, each ≤ 3000 characters, before validation
- **AND** validation passes on the split output
- **AND** the deliver callback receives the multi-block result

#### Scenario: section text cannot be split (e.g., unbreakable single run)

- **WHEN** `prepareBlocks` cannot split a `section` block's `text.text` below the 3000-char limit (e.g., a single unbroken token exceeds the limit)
- **THEN** the tool returns a validation error naming the block index, current length, and the 3000-char limit

#### Scenario: section fields outside 2–10 range

- **WHEN** a `section` block has `fields` with fewer than 2 or more than 10 items
- **THEN** the tool returns a validation error naming the count and the 2–10 range

#### Scenario: section field text exceeds 2000 chars

- **WHEN** any element in a `section` block's `fields` exceeds 2000 characters
- **THEN** the tool returns a validation error naming the block index, field index, current length, and the 2000-char limit

#### Scenario: image block missing alt_text

- **WHEN** an `image` block has an empty or missing `alt_text`
- **THEN** the tool returns a validation error naming the `alt_text` field
- **AND** image-source validation (`image_url` vs `slack_file`) is governed by the _Image Block Source — Public URL or Slack File Reference_ requirement

#### Scenario: card title exceeds 150 chars

- **WHEN** a `card` block's `title` exceeds 150 characters
- **THEN** the tool returns a validation error naming the block index, field (`title`), current length, and the 150-char limit
- **AND** does not call the deliver callback

#### Scenario: card subtitle exceeds 150 chars

- **WHEN** a `card` block's `subtitle` exceeds 150 characters
- **THEN** the tool returns a validation error naming the block index, field (`subtitle`), current length, and the 150-char limit

#### Scenario: card body exceeds 200 chars

- **WHEN** a `card` block's `body` exceeds 200 characters
- **THEN** the tool returns a validation error naming the block index, field (`body`), current length, and the 200-char limit

#### Scenario: card has none of hero_image / title / actions / body

- **WHEN** a `card` block omits all of `hero_image`, `title`, `actions`, and `body`
- **THEN** the tool returns a validation error naming the block index and explaining that at least one of `hero_image`, `title`, `actions`, or `body` is required (per Slack's documented Card schema)

#### Scenario: card hero_image is missing image_url or alt_text

- **WHEN** a `card` block's `hero_image` object is missing `image_url` or `alt_text`
- **THEN** the tool returns a validation error naming the block index and the missing field

#### Scenario: card icon is missing image_url or alt_text

- **WHEN** a `card` block's `icon` object is missing `image_url` or `alt_text`
- **THEN** the tool returns a validation error naming the block index and the missing field

#### Scenario: carousel has zero elements

- **WHEN** a `carousel` block has an `elements` array of length 0
- **THEN** the tool returns a validation error naming the block index, element count, and the 1–10 range

#### Scenario: carousel has more than 10 elements

- **WHEN** a `carousel` block has an `elements` array of length greater than 10
- **THEN** the tool returns a validation error naming the block index, element count, and the 10-element upper bound

#### Scenario: carousel element is not a card

- **WHEN** any element of a `carousel` block has a `type` other than `"card"`
- **THEN** the tool returns a validation error naming the block index, element index, the offending type, and explaining that carousel elements must be card blocks

#### Scenario: carousel child card violates a card limit

- **WHEN** any card inside a `carousel` block's `elements` violates a card-level limit (e.g., title > 150 chars, body > 200 chars, or none of hero_image/title/actions/body)
- **THEN** the tool returns a validation error naming the carousel block index, the element index, the failing field path inside the card, current length (where applicable), and the limit
- **AND** does not call the deliver callback

#### Scenario: total block count exceeds 50

- **GIVEN** validation runs AFTER `prepareBlocks` has split oversize sections AND AFTER action-button blocks have been appended to the content blocks
- **WHEN** the resulting total block count exceeds 50
- **THEN** the tool returns a validation error naming the total count, the component parts (content blocks, split-added blocks, action-button blocks), and the 50-block limit

#### Scenario: action-button blocks contribute to the 50-block budget

- **GIVEN** Claude submits 48 content blocks plus 10 actions that render as 2 action-button blocks (Slack groups buttons in rows of 5)
- **WHEN** validation runs after action appending
- **THEN** the total is 50 (48 + 2) — validation passes
- **AND** a submission of 49 content blocks plus the same 10 actions (total 51) fails validation

### Requirement: Message Preamble Renders Above Blocks

The `message` conversational-preamble field on `submit_response` SHALL, when provided, render as a prepended section block ABOVE the `blocks` array in the delivered Slack message. The preamble is not included in shareable content (`post_to` actions) — only in the displayed response. Reactions added via the `reactions` field apply to the posted message as a whole, unchanged by the presence of `message` or the block count.

#### Scenario: submit_response with both message and blocks

- **WHEN** Claude calls `submit_response` with `message: "Here's the update you asked for."` and a non-empty `blocks` array
- **THEN** the delivered Slack message contains a section block carrying the message text first
- **AND** the authored `blocks` array follows in order
- **AND** the total block count (message prepend + authored blocks + appended action blocks) is subject to the 50-block validation limit

#### Scenario: submit_response with blocks but no message

- **WHEN** Claude calls `submit_response` with `blocks` and no `message`
- **THEN** the delivered message contains the authored `blocks` only (plus any appended action blocks)
- **AND** no synthetic preamble is prepended

#### Scenario: message is excluded from post_to content

- **GIVEN** Claude submits a response with `message` set and a `post_to` action
- **WHEN** the user clicks the `post_to` button
- **THEN** only the `post_to.blocks` payload is posted to the target thread
- **AND** the `message` preamble is NOT included in the shared content

### Requirement: Reactions Applied To Block-Based Responses

The `reactions` field on `submit_response` SHALL continue to apply to the posted Slack message after delivery, regardless of block structure. Reactions target the message `ts` returned by the delivery, not individual blocks.

#### Scenario: reactions attached to a block-based response

- **WHEN** Claude calls `submit_response` with `blocks` and `reactions: ["white_check_mark", "thumbsup"]`
- **AND** delivery succeeds
- **THEN** each emoji is added as a reaction on the posted message via `reactions.add`
- **AND** reactions target the message `ts`, not any specific block

#### Scenario: invalid reactions are silently ignored

- **WHEN** a reaction name in the array is invalid or does not exist in the workspace
- **THEN** the system logs a warning
- **AND** other valid reactions are still applied
- **AND** the overall response delivery is NOT affected

### Requirement: Optional Slack Block Kit Fields Are Preserved

The block validator SHALL preserve optional Slack Block Kit fields on allowed block types (e.g., `block_id` for uniqueness/targeting, `confirm` dialogs on buttons, `accessibility_label` on elements) rather than stripping or rejecting them. The curated-type allowlist constrains which _block types_ are accepted; it does not constrain which _fields_ a block carries within an allowed type.

#### Scenario: Block Kit fields Slack ships are not gatekept

- **WHEN** Claude uses an optional Block Kit field that Slack ships on an allowed block type
- **THEN** Clack passes the field through instead of becoming a gatekeeper on every field Slack ships
- **AND** this keeps the system aligned with Decision 2 (authentic Slack Block Kit)

#### Scenario: section block with block_id is preserved

- **WHEN** Claude submits a `section` block that includes a `block_id: "intro_section"` field
- **THEN** validation passes
- **AND** the prepared output retains the `block_id` field verbatim
- **AND** the Slack API call includes the `block_id` on the posted block

#### Scenario: button with confirm dialog is preserved

- **WHEN** Claude submits an `actions` block whose button includes a `confirm: { title, text, confirm, deny }` Slack Block Kit confirmation dialog
- **THEN** validation passes
- **AND** the `confirm` payload is delivered on the button unchanged

#### Scenario: unknown block type is still rejected

- **GIVEN** the passthrough behavior for optional fields
- **WHEN** Claude submits a block whose `type` is outside the curated subset (e.g., `input`, `rich_text`, `file`, `video`)
- **THEN** validation still rejects the block, as defined by the "Claude-Authored Block Kit Responses" requirement
- **AND** passthrough applies only to optional fields _within_ allowed block types, never to disallowed block types themselves

#### Scenario: prepareBlocks does not recurse into passthrough fields

- **GIVEN** a block carries a passthrough optional field whose value happens to contain text resembling internal markdown (e.g., a `block_id: "**bold**"` that Claude chose)
- **WHEN** `prepareBlocks` runs
- **THEN** the passthrough field value is NOT transformed by `convertMarkdownToSlack`
- **AND** only text on schema-known fields (`section.text.text`, `header.text.text`, `context.elements[].text`) is converted
- **AND** the passthrough field reaches Slack byte-identical to what Claude authored

### Requirement: post_to Actions Carry Blocks

The `post_to` action SHALL carry a `blocks: Block[]` payload representing the shareable response content; it has no `content: string` field. The action MAY additionally carry optional `actions` (rendered as buttons on the cross-posted message), `reactions` (applied to the cross-posted message after delivery), and `suppress_unfurls: boolean` (disables link/media unfurling on the cross-posted message).

#### Scenario: post_to action with blocks is accepted

- **WHEN** Claude includes a `post_to` action with a valid `blocks` array
- **THEN** the tool validates the blocks using the same rules as the response body
- **AND** persists the blocks (along with any `actions`/`reactions`/`suppress_unfurls` present) to the snapshot store under the action's snapshot ID
- **AND** the semantics of `actions`, `reactions`, and `suppress_unfurls` are defined in the _post_to Carries Optional Actions_, _post_to Carries Optional Reactions_, and `link-unfurl-control` requirements

#### Scenario: post_to action with invalid blocks is rejected

- **WHEN** Claude includes a `post_to` action whose blocks fail validation
- **THEN** the tool returns a validation error identifying the action index and the block violation
- **AND** does not deliver the primary response

#### Scenario: post_to button click posts persisted blocks

- **GIVEN** a `post_to` action snapshot persisted with `{blocks}` (and optional `actions`/`reactions`/`suppressUnfurls`) at a snapshot ID
- **WHEN** the user clicks the button
- **THEN** the handler loads the snapshot, calls `prepareBlocks`, renders any `actions` as button blocks, posts the result via `chat.postMessage` to the target channel and thread (with `unfurl_links: false` and `unfurl_media: false` when the snapshot's `suppressUnfurls` is `true`), and applies any `reactions` after the post returns

#### Scenario: post_to with suppress_unfurls true posts with unfurling disabled

- **GIVEN** Claude submits `submit_response` with `{ type: "post_to", auto: true, channel: "C123", blocks, suppress_unfurls: true }`
- **WHEN** the auto-execute handler cross-posts the message
- **THEN** the `chat.postMessage` call contains `unfurl_links: false` and `unfurl_media: false`

#### Scenario: post_to button click with persisted suppressUnfurls

- **GIVEN** a `post_to` snapshot persisted with `suppressUnfurls: true`
- **WHEN** the user clicks the rendered button
- **THEN** the deferred handler posts the cross-posted message with `unfurl_links: false` and `unfurl_media: false`

#### Scenario: post_to button click with unparseable snapshot surfaces an expired error

- **GIVEN** a `post_to` action snapshot in the legacy `{text, sections}` shape (e.g., created before this change)
- **WHEN** the user clicks the button
- **THEN** the handler surfaces a friendly "link expired" error to the user rather than attempting delivery

### Requirement: Shared Message-Content Schema Across submit_response and post_to

The `submit_response` tool and the `post_to` action SHALL accept the same message-content surface — `blocks` (required), `actions` (optional/required per surface rules below), and `reactions` (optional) — defined once as a shared schema fragment and spread into both schemas. Adding a new message-content field SHALL update both surfaces without code duplication.

#### Scenario: post_to accepts blocks, actions, and reactions

- **WHEN** Claude calls `submit_response` with a `post_to` action carrying `blocks`, `actions`, and `reactions` arrays
- **THEN** the tool validates each field through the same validators used for the top-level `submit_response` fields
- **AND** persists all three on the per-button snapshot
- **AND** returns success on the deliver path

#### Scenario: top-level submit_response continues to accept the same fields

- **WHEN** Claude calls `submit_response` with top-level `blocks`, `actions`, and `reactions`
- **THEN** the tool's behavior is unchanged from today
- **AND** the fields are validated and delivered exactly as before

#### Scenario: a future content field is added in one place

- **GIVEN** a future change adds a new content field (e.g., `mentions`) to the shared `messageContentFields` fragment
- **WHEN** the change is implemented
- **THEN** both `submit_response` and `post_to.actions` automatically gain the field at the schema boundary, with no schema duplication

### Requirement: post_to Carries Optional Reactions

The `post_to` action SHALL accept an optional `reactions: string[]` field. When the `post_to` is delivered (auto-execute path or button-click path), the reactions SHALL be added to the cross-posted message via `client.reactions.add` using the same helper, error handling, and silent-ignore semantics as the top-level `submit_response.reactions` field.

#### Scenario: auto-path post_to with reactions adds reactions to the cross-posted message

- **GIVEN** Claude submits `submit_response` with `{ type: "post_to", auto: true, channel: "C123", blocks, reactions: ["white_check_mark"] }`
- **WHEN** the auto-execute handler posts the cross-posted message
- **THEN** the post returns a message timestamp
- **AND** the handler calls `addDeliveryReactions(client, "C123", ts, ["white_check_mark"])`
- **AND** each emoji is added as a reaction on the cross-posted message

#### Scenario: button-click post_to with persisted reactions adds reactions on click

- **GIVEN** Claude submits `submit_response` with a `post_to` action whose snapshot persists `{ blocks, reactions: ["thumbsup"] }`
- **WHEN** the user clicks the rendered button
- **THEN** the handler reads `snapshot.reactions` and forwards it to `postAnswerToChannel`
- **AND** after the cross-posted message is posted, each emoji is added as a reaction

#### Scenario: invalid reactions on post_to are silently ignored

- **WHEN** a `reactions` entry on a `post_to` action is invalid (e.g., unknown emoji)
- **THEN** the system logs a warning and continues
- **AND** the cross-post itself is NOT affected
- **AND** other valid reactions are still applied

#### Scenario: post_to without reactions does not call reactions.add

- **WHEN** a `post_to` action omits the `reactions` field (or provides an empty array)
- **THEN** the handler does NOT call `addDeliveryReactions`
- **AND** the cross-posted message is delivered with no reactions

### Requirement: post_to Carries Optional Actions

The `post_to` action SHALL accept an optional `actions: Action[]` field. When present, the actions SHALL be rendered as Slack action buttons on the cross-posted message via `getResponseActionBlocks`, using the **original session's ID** so click handlers route back to the original session's `intentStore` and snapshot store.

#### Scenario: top-level action variants are accepted inside post_to.actions

- **WHEN** Claude submits `post_to.actions` carrying any of the action variants accepted at the top level (`followup`, `choice`, `change`, `config_update`, `update`)
- **THEN** the actions SHALL be accepted
- **AND** the one exception is nested `post_to`, which SHALL be rejected

#### Scenario: post_to with followup action renders a button on the cross-posted message

- **GIVEN** Claude submits `submit_response` with `post_to.actions: [{ type: "followup", label: "Tell me more", prompt: "..." }]`
- **WHEN** the cross-posted message is delivered (either path)
- **THEN** the rendered Slack message includes an action block with the followup button
- **AND** the button's action_id matches the existing `clack_followup_<index>` pattern
- **AND** the button's value encodes the original session ID

#### Scenario: clicking a cross-posted ref-based action resolves against the original session

- **GIVEN** Claude staged a `propose_change` intent in session S, then submitted `submit_response` with `post_to.actions: [{ type: "change", ref: "<refId>" }]`
- **WHEN** a user clicks the rendered button on the cross-posted message
- **THEN** the click handler decodes the value, resolves session S, and looks up the ref in S's `intentStore`
- **AND** the change workflow starts as if the button had been clicked in S's original thread

#### Scenario: clicking a cross-posted followup re-engages the original session

- **GIVEN** a cross-posted message with a `followup` button whose value encodes session S
- **WHEN** a user clicks the button
- **THEN** Clack re-invokes Claude in session S with the followup prompt
- **AND** the response is delivered in S's original channel/thread, not the cross-posted location

#### Scenario: nested post_to inside post_to.actions is rejected

- **WHEN** Claude submits `submit_response` with `post_to.actions: [{ type: "post_to", blocks: [...] }]`
- **THEN** the tool returns a validation error naming the offending action index
- **AND** the error message states that nested `post_to` is not supported
- **AND** delivery is NOT attempted

#### Scenario: post_to without actions delivers without buttons

- **WHEN** a `post_to` action omits the `actions` field (or provides an empty array)
- **THEN** the cross-posted message has no action block
- **AND** delivery proceeds with `blocks` only (plus reactions if present)

### Requirement: Action Button Label Maximum Length

The `submit_response` tool SHALL cap every action-button `label` field at 40 characters (`SLACK_BUTTON_LABEL_MAX`, shared by the schema helper and the runtime validator), enforced at schema parse time and at render time. The cap applies uniformly to every action type with a `label` field: `followup`, `choice`, `post_to`, `change`, `config_update`, `update`, `skill_create`, `skill_update`, `skill_disable`, `skill_restore`.

#### Scenario: label descriptions state the cap up front

- **WHEN** Claude reads the tool schema
- **THEN** the Zod `describe()` text for each `label` field SHALL state the 40-character maximum so Claude has the constraint up front

#### Scenario: render-time check is defense in depth

- **WHEN** a code path bypasses the Zod schema (including hardcoded defaults supplied by `defaultActionLabel`)
- **THEN** the render-time check still enforces the 40-character cap

#### Scenario: required label exceeds 40 chars

- **WHEN** Claude calls `submit_response` with an action whose `label` is required (e.g. `followup`, `choice`) and is 41 characters
- **THEN** the schema parse rejects the tool call with a Zod `"String must contain at most 40 character(s)"` error naming the offending field path
- **AND** delivery is NOT attempted
- **AND** Claude receives the error inside the tool-call loop and can retry with a shorter label

#### Scenario: optional label exceeds 40 chars

- **WHEN** Claude calls `submit_response` with an optional `label` (e.g. on `change`, `config_update`, `update`, `post_to`, `skill_*`) that is 41 characters
- **THEN** the schema parse rejects the tool call with the same Zod error naming the offending field path
- **AND** delivery is NOT attempted

#### Scenario: label at exactly 40 chars is accepted

- **WHEN** Claude calls `submit_response` with a `label` of length 40
- **THEN** the schema parse accepts the tool call
- **AND** `validateActionButtonLabels` accepts the rendered button

#### Scenario: hardcoded default labels stay within the cap

- **GIVEN** the `defaultActionLabel(actionType)` function in `src/slack/blocks.ts`
- **WHEN** the function is called with every supported action type
- **THEN** every returned default string has length ≤ 40

#### Scenario: runtime validator catches a label injected outside the schema

- **GIVEN** a code path constructs a button block with a label of length 41 without going through the Zod schema
- **WHEN** `validateActionButtonLabels` runs on the resulting action blocks
- **THEN** the validator returns an error naming the offending action path, the label length, and the 40-character limit

### Requirement: post_to.actions Validated Identically To Top-Level Actions

The validators that today walk `submit_response.actions` SHALL also walk every `post_to.actions` array. Specifically, `validateRefActions`, `validateActionButtonLabels`, and `validateStagedIntentsCoverage` SHALL treat actions inside `post_to.actions` as first-class participants in their checks. The button-label length cap enforced by `validateActionButtonLabels` is 40 characters (`SLACK_BUTTON_LABEL_MAX`), matching the schema-level cap.

#### Scenario: ref inside post_to.actions is checked against the intent store

- **WHEN** Claude submits `submit_response` with `post_to.actions: [{ type: "change", ref: "<unknown-ref>" }]`
- **THEN** `validateRefActions` returns an error indicating the unknown ref and naming the offending action path (e.g., `actions[i].actions[j]`)
- **AND** delivery is NOT attempted

#### Scenario: button label inside post_to.actions exceeds the 40-char Slack visibility limit

- **WHEN** a button label inside `post_to.actions` exceeds 40 characters and somehow bypasses the schema (e.g. injected by `defaultActionLabel` after a future drift)
- **THEN** `validateActionButtonLabels` returns an error naming the offending action path, the label length, and the 40-character limit
- **AND** delivery is NOT attempted

#### Scenario: staged intent placed inside post_to.actions counts toward coverage

- **GIVEN** Claude staged a `propose_change` intent (ref X) earlier in the run
- **WHEN** Claude submits `submit_response` with `post_to.actions: [{ type: "change", ref: "X" }]` and no top-level reference to X
- **THEN** `validateStagedIntentsCoverage` accepts the response (the intent is covered by a `post_to.actions` entry)
- **AND** delivery proceeds

### Requirement: post_to Snapshot Captures actions and reactions

The per-button snapshot persisted for each `post_to` action SHALL store `actions` and `reactions` alongside `text` and `blocks` so the button-click delivery path can replay them after an arbitrary delay between submit time and click time.

#### Scenario: snapshot includes actions and reactions when present

- **WHEN** `submit_response` persists a snapshot for a `post_to` action that has `actions` and `reactions`
- **THEN** the snapshot record includes both fields verbatim
- **AND** the snapshot ID stored on the rendered button resolves to that record

#### Scenario: snapshot omits actions and reactions when absent

- **WHEN** `submit_response` persists a snapshot for a `post_to` action that omits `actions` and `reactions`
- **THEN** the snapshot record contains `text` and `blocks` only (no spurious empty arrays)

#### Scenario: button-click delivery replays snapshot actions and reactions

- **GIVEN** a snapshot persisted with `{ blocks, actions, reactions }`
- **WHEN** the user clicks the corresponding button
- **THEN** the handler renders `actions` as button blocks, posts the combined message, and applies `reactions` after delivery

### Requirement: addDeliveryReactions Helper Is Shared Across Outbound Surfaces

The reaction-application helper that today lives inside `src/slack/handlers/handlerResponse.ts` SHALL be exported from a shared module (`src/slack/messageReactions.ts`) and consumed by both the `submit_response` delivery path and the `post_to` delivery paths. No outbound surface SHALL reimplement reaction-application logic.

#### Scenario: submit_response delivery uses the shared helper

- **WHEN** the streamer/fallback delivery path applies reactions after posting
- **THEN** it imports `addDeliveryReactions` from `src/slack/messageReactions.ts`

#### Scenario: post_to delivery (auto + button) uses the shared helper

- **WHEN** the auto-execute handler or the button-click handler applies reactions to the cross-posted message
- **THEN** it imports `addDeliveryReactions` from `src/slack/messageReactions.ts`

#### Scenario: a future change to reaction error handling lands in one place

- **GIVEN** a future change wants to alter how reaction-application errors are logged or retried
- **WHEN** the change is implemented in `src/slack/messageReactions.ts`
- **THEN** all outbound surfaces inherit the new behavior automatically

### Requirement: Nested post_to Is Rejected

The `post_to` action SHALL NOT contain a nested `post_to` action inside its `actions` array. The validator SHALL reject any such configuration with an actionable error.

#### Scenario: nested post_to fails validation

- **WHEN** Claude submits `submit_response` whose `actions` includes a `post_to` action whose own `actions` includes another `post_to`
- **THEN** the tool returns a validation error identifying the offending action path
- **AND** the message states that nested `post_to` is not supported and suggests using a separate `post_to` at the top level

#### Scenario: top-level post_to remains valid

- **WHEN** Claude submits `submit_response` with one or more top-level `post_to` actions, each carrying its own `blocks`/`actions`/`reactions`
- **THEN** all top-level `post_to` actions are accepted
- **AND** the recursion check applies only to actions _inside_ a `post_to.actions` array

### Requirement: Centralized Block Handling Across Outbound Surfaces

All Claude-authored outbound surfaces SHALL consume the central `src/slack/blocks.ts` module for block schema, validation, and preparation. No outbound surface SHALL implement its own block validation or markdown conversion.

#### Scenario: submit_response uses the central module

- **WHEN** `submit_response` processes a `blocks` array
- **THEN** it calls `validateBlocks` from `src/slack/blocks.ts` for validation
- **AND** calls `prepareBlocks` from the same module for markdown conversion and text splitting before delivery

#### Scenario: post_to handler uses the central module

- **WHEN** the `post_to` button handler prepares a persisted blocks payload for posting
- **THEN** it calls `prepareBlocks` from `src/slack/blocks.ts` rather than any local preparation logic

#### Scenario: plugin SDK scheduled-message delivery uses the central module

- **WHEN** a scheduled message is delivered via the plugin SDK path
- **THEN** the delivery code calls `validateBlocks` and `prepareBlocks` from `src/slack/blocks.ts` before posting

### Requirement: post_top_level Flag on submit_response

The `submit_response` tool SHALL accept an optional `post_top_level: boolean` field when the session's trigger type supports channel-top-level delivery. When set to `true`, the response is delivered as a top-level channel message (no `thread_ts`) instead of a thread reply, and any pre-existing thinking indicator in the thread is removed.

#### Scenario: post_top_level field is exposed for supported triggers

- **WHEN** the `submit_response` tool schema is constructed for a session whose trigger type is `autoRespond`, `threadReply`, `mentions`, or `reactions`
- **THEN** the `post_top_level` field is included in the schema
- **AND** its description names canonical use cases (auto-respond rules that direct to the channel, announcement-style broadcasts)

#### Scenario: post_top_level field is omitted for triggers without channel top-level

- **WHEN** the trigger type is `directMessages`, `scheduled`, or the Changes Workflow worker mode
- **THEN** the `post_top_level` field is NOT included in the schema
- **AND** Claude cannot set it

#### Scenario: post_top_level: true routes delivery to channel top-level

- **GIVEN** a session with a supported trigger type and a streamer posting a thinking indicator in the thread
- **WHEN** Claude calls `submit_response` with `post_top_level: true` and a normal response
- **THEN** the deliver callback receives `postTopLevel: true`
- **AND** the streamer's in-thread message is deleted before the final post
- **AND** the response is posted to the session's channel via `chat.postMessage` without a `thread_ts`
- **AND** the tool's success result includes `postedTopLevel: true`

#### Scenario: post_top_level: false or unset preserves thread delivery

- **WHEN** Claude calls `submit_response` without `post_top_level` (or with `post_top_level: false`)
- **THEN** the deliver callback is called without the `postTopLevel` flag (or with it undefined)
- **AND** the response is finalized in the thread via the streamer, as before

### Requirement: Duplicate Post_to Rejection When post_top_level Is Set

The `submit_response` tool SHALL reject a response that sets `post_top_level: true` and also includes a `post_to` action targeting the session's channel without a `thread_ts` — that combination would duplicate the primary delivery. The existing `topLevelDeliveryChannel` validation is extended to recognize the session's channel as the effective top-level target when `post_top_level: true`.

#### Scenario: post_to targeting the same channel without thread_ts is rejected

- **GIVEN** a session whose channel is `C_SESSION`
- **WHEN** Claude calls `submit_response` with `post_top_level: true` AND a `post_to` action with `channel: "C_SESSION"` and no `thread_ts`
- **THEN** the tool returns an error indicating the `post_to` would duplicate the top-level post
- **AND** does NOT call the deliver callback
- **AND** does NOT record the response as delivered

#### Scenario: post_to targeting a DIFFERENT channel is allowed

- **GIVEN** a session whose channel is `C_SESSION`
- **WHEN** Claude calls `submit_response` with `post_top_level: true` AND a `post_to` action with `channel: "C_OTHER"` and no `thread_ts`
- **THEN** the tool accepts the response
- **AND** delivers the primary response to `C_SESSION` top-level
- **AND** the `post_to` is rendered as a button/auto action for `C_OTHER`

#### Scenario: post_to targeting the same channel WITH thread_ts is allowed

- **GIVEN** a session whose channel is `C_SESSION`
- **WHEN** Claude calls `submit_response` with `post_top_level: true` AND a `post_to` action with `channel: "C_SESSION"` and `thread_ts: "1234.5678"`
- **THEN** the tool accepts the response
- **AND** the `post_to` is not treated as a duplicate (different destination: a specific thread vs channel top-level)

### Requirement: DeliverFn Supports postTopLevel Routing

The `DeliverFn` type SHALL accept an optional `postTopLevel` boolean and an optional `suppressUnfurls` boolean. When `postTopLevel` is `true`, the implementation SHALL delete the streamer's in-thread message (if any) and post via `chat.postMessage` without a `thread_ts`. When `suppressUnfurls` is `true`, the implementation SHALL include `unfurl_links: false` and `unfurl_media: false` in the `chat.postMessage` call.

#### Scenario: deliver without postTopLevel replies in thread

- **WHEN** the deliver callback is invoked without `postTopLevel` (or with `false`)
- **THEN** delivery is the thread-reply delivery

#### Scenario: postTopLevel routes via chat.postMessage without thread_ts

- **WHEN** the deliver callback is invoked with `postTopLevel: true`
- **THEN** the implementation calls `client.chat.postMessage` with the session's `channel` and without `thread_ts`
- **AND** the streamer (if present) is stopped and its message is deleted before the post

#### Scenario: postTopLevel delivery failure surfaces to the caller

- **WHEN** `chat.postMessage` throws during a top-level post
- **THEN** the deliver callback returns `{ ok: false, error }` with the error message
- **AND** the caller (submit_response) returns a `delivery_failed` tool error to Claude

#### Scenario: deliver with suppressUnfurls true forwards to postMessage

- **WHEN** the deliver callback is invoked with `suppressUnfurls: true`
- **THEN** the resulting `chat.postMessage` call contains `unfurl_links: false` and `unfurl_media: false`
- **AND** both thread-reply and top-level routing variants honor the flag identically

#### Scenario: deliver without suppressUnfurls

- **WHEN** the deliver callback is invoked without `suppressUnfurls` (or with `false`)
- **THEN** the resulting `chat.postMessage` call does NOT include `unfurl_links` or `unfurl_media`

### Requirement: Markdown Block Support

The `submit_response` tool SHALL accept blocks of `type: "markdown"` with a required `text` field containing GitHub-flavored markdown. The preparer SHALL pass `markdown` blocks through untouched — no `convertMarkdownToSlack` and no client-side splitting. The validator SHALL enforce a cumulative cap of 12,000 characters across the `text` of all `markdown` blocks in a single delivered payload, mirroring Slack's documented limit.

#### Scenario: markdown block accepted and passed through

- **WHEN** Claude calls `submit_response` with a `markdown` block whose `text` is well under 12,000 cumulative chars
- **THEN** the schema parse passes
- **AND** `prepareBlocks` returns the block unchanged (no markdown conversion, no splitting)
- **AND** validation passes
- **AND** the deliver callback receives the markdown block as authored
- **AND** Clack does not pre-split; Slack itself handles oversize markdown blocks by splitting them server-side into multiple blocks

#### Scenario: cumulative markdown text exceeds 12,000 chars

- **GIVEN** the `blocks` array contains multiple `markdown` blocks whose `text` lengths sum to more than 12,000 characters
- **WHEN** the tool validates the blocks
- **THEN** the tool returns a validation error naming the cumulative character count and the 12,000-char limit
- **AND** the error suggests reducing total markdown content or splitting across multiple responses
- **AND** the deliver callback is not called

#### Scenario: a single markdown block exceeds 12,000 chars

- **WHEN** Claude submits one `markdown` block whose `text` alone exceeds 12,000 characters
- **THEN** the tool returns a validation error citing the cumulative cap (it is the same constraint, by definition the cumulative sum)
- **AND** the deliver callback is not called

#### Scenario: markdown block missing text

- **WHEN** Claude submits a `markdown` block with no `text` field, or `text: ""`
- **THEN** the schema parse rejects the block with an error identifying the missing/empty `text` field

### Requirement: Top-Level Table Parameter

The `submit_response` tool SHALL accept an optional top-level `table` parameter, sibling to `blocks`. When present, `table` is a single authored table with a required `rows` field — an array of row arrays of cells. Each cell SHALL be either (a) a bare string, (b) `{ type: "raw_text", text }`, or (c) `{ type: "rich_text", elements: [...] }`. The schema enforces "at most one table per message" structurally (single optional field).

#### Scenario: top-level table accepted with bare-string cells

- **WHEN** Claude calls `submit_response` with a `table` parameter whose rows contain bare-string cells
- **THEN** the schema parse passes
- **AND** `prepareTable` wraps each bare-string cell as `{ type: "raw_text", text: <string> }`
- **AND** validation passes
- **AND** the deliver callback receives the prepared blocks plus the rendered table appended at the end

#### Scenario: top-level table cell with rich_text elements passed through

- **WHEN** Claude calls `submit_response` with a `table` parameter containing a cell of shape `{ type: "rich_text", elements: [...] }`
- **THEN** the schema parse passes
- **AND** `prepareTable` does not modify the rich_text cell
- **AND** validation passes
- **AND** the rendered table carries the rich_text cell as authored

#### Scenario: default variant renders a legacy table block

- **GIVEN** a `table` parameter with `variant` absent or `"table"`
- **WHEN** it reaches the Slack send boundary
- **THEN** the outgoing `blocks` argument contains a block of `type: "table"` with `column_settings` preserved

#### Scenario: data_table variant renders a data_table block

- **GIVEN** a `table` parameter with `variant: "data_table"`
- **WHEN** it reaches the Slack send boundary
- **THEN** the outgoing `blocks` argument contains a block of `type: "data_table"` (not `type: "table"`)
- **AND** string/`raw_text` cells appear as `data_table` raw-text cells, `rich_text` cells pass through unchanged
- **AND** any authored `column_settings` is dropped (Slack's `data_table` has no per-column alignment)
- **AND** the block carries the default `page_size` constant and a `caption`

#### Scenario: default variant enforces the 100-row cap

- **WHEN** a default-variant `table` parameter has more than 100 rows
- **THEN** the tool returns a validation error naming the row count and the 100-row limit
- **AND** the deliver callback is not called

#### Scenario: data_table variant enforces the 200-row cap

- **WHEN** a `variant: "data_table"` `table` parameter has more than 200 rows
- **THEN** the tool returns a validation error naming the row count and the 200-row limit
- **AND** the deliver callback is not called

#### Scenario: oversized data_table falls back to legacy rendering

- **GIVEN** a `variant: "data_table"` table
- **WHEN** the converted `data_table` payload's estimated serialized size exceeds 20,000 characters
- **THEN** delivery renders the legacy `table` block for that message instead
- **AND** a log line records the fallback
- **AND** the message posts successfully

#### Scenario: top-level table row exceeds 20 cells

- **WHEN** any row of the `table` parameter has more than 20 cells
- **THEN** the tool returns a validation error naming the row index, cell count, and the 20-cell limit
- **AND** the deliver callback is not called

#### Scenario: top-level table column_settings exceeds 20 entries

- **WHEN** the `table` parameter has a `column_settings` array with more than 20 items
- **THEN** the tool returns a validation error naming the count and the 20-item limit

#### Scenario: string or raw_text cell exceeds 2,000 chars

- **WHEN** a string or `raw_text` cell's text in the `table` parameter exceeds 2,000 characters
- **THEN** the tool returns a validation error naming the row index, cell index, current length, and the 2,000-char limit

#### Scenario: rich_text cell skips per-cell text cap

- **WHEN** a `rich_text` cell in the `table` parameter contains element-tree text that would exceed 2,000 characters when rendered
- **THEN** the tool does NOT raise a per-cell text-cap error (we don't measure rich_text element text — rendering correctness is enforced server-side)

#### Scenario: top-level table appended to blocks at delivery

- **GIVEN** Claude calls `submit_response` with a `blocks` array of N entries and a non-null `table` parameter
- **WHEN** the deliver callback posts the message via `chat.postMessage`
- **THEN** the outgoing `blocks` argument contains the N prepared content blocks followed by the rendered table block as the last entry

#### Scenario: post_to action accepts a sibling table

- **WHEN** Claude includes a `post_to` action with a `blocks` array and a `table` parameter
- **THEN** the schema parse and validation apply the same rules as the top-level `submit_response.table` (including the variant-dependent row cap)
- **AND** the per-button snapshot persists `blocks` and `table` together
- **AND** at delivery (auto-execute or button-click path), the rendered table block (legacy or `data_table` per its `variant`) is appended to the cross-posted `blocks` argument

#### Scenario: post_to without table delivers blocks only

- **WHEN** a `post_to` action omits the `table` parameter
- **THEN** the cross-posted message receives the `blocks` argument unchanged (no table appended)
- **AND** the snapshot stores no `table` field

### Requirement: Table Preparation and Validation Caps

The preparer SHALL normalize bare-string table cells into `{ type: "raw_text", text }` and pass the other cell forms through untouched. The validator SHALL enforce: a row cap of 100 for the default variant and 200 for `data_table`; at most 20 cells per row; at most 20 entries in the optional `column_settings` array; and, for string and `raw_text` cells, at most 2,000 characters of text.

#### Scenario: raw_text cell passed through

- **WHEN** a `table` cell is authored as `{ type: "raw_text", text }`
- **THEN** the preparer passes it through untouched

#### Scenario: rich_text cells are exempt from the text cap

- **WHEN** a `table` cell is a `rich_text` cell
- **THEN** the per-cell text cap is NOT enforced, because computing rendered text length would require encoding Slack's rich_text element schema

### Requirement: Table Variant Rendering

The `table` parameter SHALL carry an optional `variant: "table" | "data_table"` field (default `"table"`) that selects the block emitted at delivery, and an optional `caption` used only by the `data_table` variant. At the Slack send boundary the prepared table SHALL be rendered and appended to the `blocks` array passed to `chat.postMessage`; the same rendering applies to `post_to` sibling tables.

#### Scenario: default variant keeps legacy table rendering

- **WHEN** a table with `variant` absent or `"table"` is rendered
- **THEN** it renders as the legacy Slack `table` block, with `column_settings` alignment/wrap preserved byte-for-byte

#### Scenario: data_table variant rendering details

- **WHEN** a table with `variant: "data_table"` is rendered
- **THEN** it renders as a Slack `data_table` block (interactive pagination and sortable columns)
- **AND** the `caption` is set from the authored value, or a default label when none is authored
- **AND** any authored `column_settings` is dropped because Slack's `data_table` has no per-column alignment
- **AND** when the estimated serialized size of the converted `data_table` exceeds Slack's 20,000-character aggregate cap, delivery SHALL fall back to the legacy `table` block for that message (with a log line) instead of failing

#### Scenario: Claude selects the variant, not the block type

- **WHEN** Claude authors a table
- **THEN** Claude selects the variant per use case
- **AND** it never selects the raw Slack block type directly

### Requirement: Top-Level Chart Parameter

The `submit_response` tool and every `post_to` action SHALL accept an optional top-level `chart` parameter, sibling to `blocks` and `table`. The parameter is a curated payload: `{ chart_type: "pie" | "bar" | "area" | "line", title?, segments?, series?, axis_config? }`. At delivery, the chart renders as a Slack `data_visualization` block appended after the prepared content blocks and before the table block when both are present.

#### Scenario: at most one chart per message

- **WHEN** Claude authors a chart
- **THEN** the single optional `chart` field structurally enforces at most one chart per message

#### Scenario: valid pie chart accepted and rendered

- **WHEN** Claude calls `submit_response` with `chart: { chart_type: "pie", segments: [...] }` containing 1–12 labeled segments
- **THEN** validation passes
- **AND** the outgoing `blocks` argument contains a `data_visualization` block built from the payload, positioned after the content blocks and before any table block

#### Scenario: pie chart with series rejected

- **WHEN** the `chart` parameter has `chart_type: "pie"` and a `series` field
- **THEN** the tool returns a validation error stating that `pie` takes `segments`, not `series`
- **AND** the deliver callback is not called

#### Scenario: series chart bounds enforced

- **WHEN** a `bar`, `area`, or `line` chart has more than 12 series, or any series has more than 20 data points
- **THEN** the tool returns a validation error naming the offending count and the limit

#### Scenario: label and title caps enforced

- **WHEN** any segment/series label exceeds 20 characters or the `title` exceeds 50 characters
- **THEN** the tool returns a validation error naming the offending field, its length, and the cap

#### Scenario: explicit categories must cover every data-point label

- **WHEN** a series chart supplies `axis_config.categories` that omit a data-point label
- **THEN** the tool returns a validation error naming the missing label(s)
- **AND** omitting `axis_config.categories` entirely is accepted (categories are auto-derived at render)

#### Scenario: chart appended before table when both present

- **WHEN** Claude calls `submit_response` with both a `chart` and a `table` parameter
- **THEN** the outgoing `blocks` argument places the `data_visualization` block after the content blocks and before the table block

#### Scenario: post_to action carries a chart

- **WHEN** Claude includes a `post_to` action with a valid `chart` parameter
- **THEN** validation applies the same rules as the top-level `submit_response.chart`
- **AND** the per-button snapshot persists the chart alongside `blocks` and `table`
- **AND** at delivery the `data_visualization` block is appended to the cross-posted message

### Requirement: Chart Validation Rules

A `validateChart` function (not zod refinements, to preserve JSON-Schema serializability) SHALL enforce: `pie` requires `segments` (1–12 entries) and forbids `series`; `bar`/`area`/`line` require `series` (1–12, each with 1–20 data points) and forbid `segments`; labels at most 20 characters; `title` at most 50 characters; and, when explicit `axis_config.categories` are supplied, every series data-point label must appear among them.

#### Scenario: duplicate series names rejected

- **WHEN** a `bar`, `area`, or `line` chart carries two series with the same name
- **THEN** `validateChart` rejects the chart, because series names SHALL be unique

### Requirement: Multi-Message Top-Level Fields Gated To Scheduled Trigger

The `submit_response` tool SHALL expose two optional fields, `additional_messages` and `thread_replies`, on the top-level schema ONLY when `SubmitResponseDeps.allowMultiMessage === true`. The scheduled (cron) trigger handler SHALL set this flag; every other trigger handler (DM, @mention, reaction, auto-respond, thread-reply, Changes Workflow worker mode) SHALL leave it unset, hiding the fields from Claude entirely.

#### Scenario: Non-scheduled trigger channel is the user's conversation space

- **GIVEN** a non-scheduled context, where the trigger channel is the user's conversation space
- **WHEN** a top-level `additional_messages` would post top-level to that channel
- **THEN** that is almost never what the user wants (they'd ask via a `post_to` action with an explicit `channel` instead), which is why the fields are hidden there
- **AND** the `post_to.additional_messages` / `post_to.thread_replies` fields stay available everywhere (see _Multi-Message Inside post_to_)

#### Scenario: Scheduled trigger exposes both fields

- **GIVEN** a `submit_response` tool built from deps with `allowMultiMessage: true`
- **WHEN** the tool's input schema is inspected
- **THEN** the schema contains both `additional_messages` and `thread_replies` as optional fields

#### Scenario: DM / @mention / reaction / auto-respond / worker triggers hide both fields

- **GIVEN** a `submit_response` tool built from deps with `allowMultiMessage` unset (DM, @mention, reaction, auto-respond, thread-reply, worker)
- **WHEN** the tool's input schema is inspected
- **THEN** neither `additional_messages` nor `thread_replies` is present
- **AND** any value Claude passes for those fields is silently dropped by zod's default non-strict parsing

#### Scenario: allowMultiMessage is derived from session.triggerType

- **WHEN** the query-mode context builder (`src/claude/index.ts`) constructs `QueryToolContext`
- **THEN** `allowMultiMessage` is set to `session.triggerType === "scheduled"`
- **AND** no other handler path enables the flag

### Requirement: Multi-Message Inside post_to

The `post_to` action SHALL accept the same `additional_messages` and `thread_replies` optional fields as the top-level surface, with the same shape and caps. These fields SHALL behave identically to the top-level fields: `additional_messages` are each delivered as a separate top-level channel message to the post_to's target channel; `thread_replies` are each delivered as a thread reply under the post_to's cross-posted message ts.

#### Scenario: post_to in any trigger context can carry followers

- **GIVEN** a session in any trigger context (e.g., a DM)
- **WHEN** Claude calls `submit_response` with a `post_to` action that includes `additional_messages: [...]`
- **THEN** the schema accepts the `additional_messages` inside `post_to`
- **AND** validation, snapshot persistence, and delivery proceed for the post_to batch

#### Scenario: post_to additional_messages are independent top-level posts

- **WHEN** a `post_to` action with `additional_messages` is delivered (via auto-execute or button click)
- **THEN** the primary cross-post lands per the post_to's `channel`/`thread_ts` rules
- **AND** each `additional_messages[i]` is posted to the same `channel` as a separate top-level message (no `thread_ts`), regardless of the post_to's own `thread_ts`

#### Scenario: post_to thread_replies thread under the cross-post

- **WHEN** a `post_to` action with `thread_replies` is delivered
- **THEN** the primary cross-post returns a `ts`
- **AND** each `thread_replies[i]` is posted with `thread_ts` equal to that returned `ts`

### Requirement: Configurable additional_messages Cap

The system SHALL accept an optional `submitResponse.maxAdditionalMessages: number` field in `config.json`, default `5`, validated at boot to integer range `[1, 10]` inclusive. The validated value SHALL be threaded through `QueryToolContext` and `SubmitResponseDeps` and used as the upper bound on the length of any `additional_messages` array — at the top level (when allowed) and inside every `post_to` action.

#### Scenario: Config absent defaults to 5

- **WHEN** `config.json` has no `submitResponse` section, OR has `submitResponse: {}` without `maxAdditionalMessages`
- **THEN** the parsed config carries `maxAdditionalMessages: 5`
- **AND** the field flows through to `SubmitResponseDeps.maxAdditionalMessages`

#### Scenario: Config value within range is accepted

- **WHEN** `config.json` has `submitResponse: { maxAdditionalMessages: 3 }`
- **THEN** `loadConfig` accepts the value
- **AND** the schema cap on `additional_messages` becomes 3 at every layer

#### Scenario: Config value below range is rejected at boot

- **WHEN** `config.json` has `submitResponse: { maxAdditionalMessages: 0 }`
- **THEN** `loadConfig` throws an error identifying the path and the valid range `[1, 10]`

#### Scenario: Config value above range is rejected at boot

- **WHEN** `config.json` has `submitResponse: { maxAdditionalMessages: 11 }`
- **THEN** `loadConfig` throws an error identifying the path and the valid range `[1, 10]`

#### Scenario: Non-integer config value is rejected

- **WHEN** `config.json` has `submitResponse: { maxAdditionalMessages: 4.5 }`
- **THEN** `loadConfig` throws an error stating the value must be an integer

#### Scenario: additional_messages exceeding configured cap is rejected

- **GIVEN** `maxAdditionalMessages: 3`
- **WHEN** Claude calls `submit_response` with `additional_messages` of length 4
- **THEN** the schema parse rejects with a zod "array too long" error naming the field path and the cap (since `additional_messages` uses `z.array(...).max(cap)` with the configured value)
- **AND** delivery is NOT attempted

#### Scenario: post_to.additional_messages uses the same configured cap

- **GIVEN** `maxAdditionalMessages: 3`
- **WHEN** Claude calls `submit_response` with a `post_to` action whose `additional_messages` has length 5
- **THEN** the schema parse rejects with a zod "array too long" error naming the action path

### Requirement: thread_replies Sanity Ceiling

The number of entries in any `thread_replies` array — at the top level (when allowed) and inside `post_to` actions — SHALL be bounded by a fixed sanity ceiling of `20`. This ceiling is NOT configurable and is enforced at the schema level (via `z.array(...).max(20)`).

#### Scenario: thread_replies up to 20 entries is accepted

- **WHEN** Claude calls `submit_response` (or a `post_to`) with `thread_replies` of length 20
- **THEN** the schema parse succeeds
- **AND** the batch validation proceeds (other gates may still reject for other reasons)

#### Scenario: thread_replies exceeding 20 entries is rejected

- **WHEN** Claude calls `submit_response` (or a `post_to`) with `thread_replies` of length 21
- **THEN** the schema parse rejects with the standard zod "array too long" error naming the field path and the 20-entry maximum
- **AND** delivery is NOT attempted

### Requirement: Per-Message Payload Shape

Each entry in `additional_messages`, `thread_replies`, `post_to.additional_messages`, and `post_to.thread_replies` SHALL be a `MessagePayload` object with the following shape: `blocks: Block[]` (required, at least one), `table?: TableBlock`, `actions?: Action[]`, `reactions?: string[]`. The fields `message`, `post_top_level`, `attention_level`, `skip_response`, and `suppress_unfurls` SHALL NOT be present on `MessagePayload`.

#### Scenario: MessagePayload is a strict schema

- **GIVEN** `MessagePayload` is defined as a strict (`.strict()`) zod object
- **WHEN** an entry carries an unknown key
- **THEN** the key produces an "unrecognized key" error at the schema boundary

#### Scenario: MessagePayload accepts blocks plus optional fields

- **WHEN** an `additional_messages[i]` entry has `{ blocks, table, actions, reactions }`
- **THEN** the schema accepts the entry
- **AND** each optional field is validated by the same validators that handle the corresponding primary-level field

#### Scenario: MessagePayload rejects primary-only fields

- **WHEN** an `additional_messages[i]` entry includes `message`, `post_top_level`, `attention_level`, or `skip_response`
- **THEN** zod rejects with an "unrecognized key" error naming the offending field and the entry index
- **AND** those fields (and `suppress_unfurls`) are session-level signals carried only on the primary `submit_response` payload

#### Scenario: MessagePayload requires non-empty blocks

- **WHEN** an `additional_messages[i]` entry has `blocks: []`
- **THEN** zod rejects with the standard "array too short" error naming the field path and the minimum of 1

### Requirement: Atomic Batch Validation With Aggregated Errors

The `submit_response` tool SHALL validate every gate across the whole batch — primary, every `additional_messages` entry, every `thread_replies` entry, every `post_to` and its own `additional_messages` / `thread_replies` entries — collecting ALL errors before deciding to deliver. If any error exists, the entire batch SHALL be refused. No partial delivery SHALL occur.

#### Scenario: Error result shapes

- **WHEN** validation collects a single error
- **THEN** the tool SHALL return `{ error: "<the error message>" }` (compatible with the existing per-error tags)
- **AND** for multiple errors the tool SHALL return `{ error: "invalid_batch", details: string[] }` where each entry in `details` carries a path identifying the offending location (e.g., `additional_messages[1].blocks[0].text`)

#### Scenario: All-valid batch passes validation

- **WHEN** every block, table, label, ref, intent-coverage, and length gate passes across the primary and all followers
- **THEN** validation produces no errors
- **AND** the tool proceeds to sequential delivery

#### Scenario: Single error in primary refuses whole batch

- **WHEN** the primary has a 200-char `header.text` (exceeds 150-char limit) and all followers are valid
- **THEN** the tool returns `{ error: "<field>: <message>" }` carrying the primary's error directly
- **AND** does NOT call `deliver` for any message

#### Scenario: Single error in a follower refuses whole batch

- **WHEN** the primary is valid but `additional_messages[1]` has an invalid block
- **THEN** the tool returns `{ error: "additional_messages[1].<field>: <message>" }`
- **AND** delivery is NOT attempted for any message

#### Scenario: Multiple errors across batch returned together

- **WHEN** the primary has an oversize header AND `additional_messages[0]` has an invalid block AND `thread_replies[2].actions[0].ref` is unknown
- **THEN** the result is `{ error: "invalid_batch", details: [...] }`, with `details` containing a separate entry for EACH error, each with its own path
- **AND** no partial delivery occurs
- **AND** Claude can fix all issues in a single retry

#### Scenario: Ref-coverage walks the full batch

- **GIVEN** Claude staged a `propose_change` intent (ref X) earlier in the run
- **WHEN** Claude places the change action inside `thread_replies[0].actions[1]` and nowhere else
- **THEN** `validateStagedIntentsCoverage` accepts the response (the intent is covered by a thread reply)
- **AND** delivery proceeds

#### Scenario: post_to duplicate-channel guard sees the full batch

- **WHEN** Claude calls `submit_response` with `post_top_level: true` (delivering primary to channel `C_SESSION`) AND a `post_to` action with `channel: "C_SESSION"` and no `thread_ts` is placed inside `thread_replies[0].actions[0]`
- **THEN** `validatePostToActions` walks all batch levels and detects the duplicate
- **AND** returns an error pathed to `thread_replies[0].actions[0]`

#### Scenario: Length limit applies per message

- **GIVEN** the 10,000-char Slack message text limit
- **WHEN** the primary's displayed text is 9,500 chars AND `additional_messages[0]`'s displayed text is also 9,500 chars
- **THEN** both messages independently pass the length gate
- **AND** the sum is NOT checked against the limit (each Slack message gets its own budget)

### Requirement: Sequential Batch Delivery

After all validation passes, the tool SHALL deliver messages sequentially in the order: primary first, then each `additional_messages[i]` in order, then each `thread_replies[i]` in order. The streamer (thinking indicator) SHALL be consumed exactly once, by the primary delivery. Each follower message SHALL be delivered via the same `DeliverFn`.

#### Scenario: thread_replies fall back to the primary's ts

- **GIVEN** the primary is not posted top-level and the session thread ts isn't wired
- **WHEN** the tool delivers `thread_replies[i]` as **threaded replies** via `deliver({ ..., threadTs })`
- **THEN** the thread context falls back to the primary's returned `ts`

#### Scenario: Primary consumes the streamer; followers post via chat.postMessage

- **GIVEN** a thinking-indicator streamer is active in the thread
- **WHEN** the tool delivers a batch of primary + 2 `additional_messages`
- **THEN** the streamer is consumed exactly once (during primary delivery)
- **AND** the primary is posted at the streamer's position
- **AND** each follower is posted via `chat.postMessage` without streamer interaction

#### Scenario: additional_messages each post top-level to the channel

- **GIVEN** the session is processing any trigger (DM, @mention, scheduled, etc.) and Claude submits `additional_messages: [m1, m2]`
- **WHEN** the tool delivers the batch
- **THEN** the primary is delivered through the existing path for its trigger context
- **AND** `m1` and `m2` are each delivered with `postTopLevel: true` (no `thread_ts`) so each lands as a separate top-level channel message in the session's target channel
- **AND** the follower-delivery path inside `DeliverFn` bypasses the `alreadyDelivered` guard so multiple top-level posts in one batch are allowed

#### Scenario: thread_replies use primary's ts as thread_ts when posted top-level

- **GIVEN** `post_top_level: true` and `thread_replies: [m1, m2]`
- **WHEN** the primary is delivered top-level and returns `ts: "1234.5678"`
- **THEN** `m1` is delivered with `threadTs: "1234.5678"`
- **AND** `m2` is delivered with `threadTs: "1234.5678"`

#### Scenario: thread_replies use the existing thread ts when primary is a thread reply

- **GIVEN** the session is processing a thread reply (existing thread ts `9999.1111`) and Claude submits `thread_replies: [m1, m2]` without `post_top_level`
- **WHEN** the tool delivers the batch
- **THEN** the primary is delivered as a thread reply to `9999.1111`
- **AND** `m1` and `m2` are each delivered with `threadTs: "9999.1111"`

#### Scenario: Mid-batch delivery failure stops the batch

- **WHEN** the primary delivers successfully but the second `additional_messages` call returns `{ ok: false, error: "channel_archived" }`
- **THEN** the tool returns `{ error: "delivery_failed", details: "additional_messages[1]: channel_archived", messagesDelivered: 2 }`
- **AND** does NOT attempt to deliver later messages in the batch
- **AND** does NOT attempt to delete the already-posted primary or `additional_messages[0]` (already-posted messages remain, no rollback)
- **AND** in general a mid-batch failure returns `{ error: "delivery_failed", details: "<path>: <reason>", messagesDelivered: <count> }` to Claude

#### Scenario: Success result reports delivered counts

- **WHEN** a batch of primary + 3 `additional_messages` delivers successfully
- **THEN** the tool's success result includes `messagesDelivered: 4` so Claude sees confirmation
- **AND** the result also includes the existing `blocksCount`/`actionsCount` for the primary

### Requirement: DeliverFn Follower Path

The `DeliverFn` type SHALL accept an optional `threadTs?: string` parameter. On the **follower-delivery path** — `alreadyDelivered === true` AND either `threadTs` OR `postTopLevel` is set — the implementation SHALL bypass the `alreadyDelivered` guard and post via `chat.postMessage`: with that `thread_ts` when `threadTs` is set, else to the channel without `thread_ts`. Neither follower path SHALL touch the streamer (the primary consumed it).

#### Scenario: threadTs after primary routes to chat.postMessage with thread_ts

- **GIVEN** `alreadyDelivered === true`
- **WHEN** `deliver({ blocks, threadTs: "1234.5678" })` is called
- **THEN** the implementation calls `client.chat.postMessage` with the channel and `thread_ts: "1234.5678"`
- **AND** does NOT touch the streamer

#### Scenario: postTopLevel after primary routes to top-level channel post

- **GIVEN** `alreadyDelivered === true`
- **WHEN** `deliver({ blocks, postTopLevel: true })` is called
- **THEN** the implementation calls `client.chat.postMessage` with the channel and NO `thread_ts`
- **AND** does NOT touch the streamer or attempt to delete it

#### Scenario: Duplicate primary delivery is still rejected

- **GIVEN** `alreadyDelivered === true`
- **WHEN** `deliver({ blocks })` is called without `threadTs` or `postTopLevel`
- **THEN** the implementation returns `{ ok: false, error: "Response already delivered" }` (the duplicate-primary guard)

#### Scenario: Existing single-message callers unaffected

- **WHEN** a caller invokes `deliver({ blocks, reactions })` once (no follower flags) and `alreadyDelivered` was false
- **THEN** the existing behavior (post via streamer or fallback to thread reply) applies unchanged
- **AND** whenever `alreadyDelivered` is false, the primary-delivery branches apply

### Requirement: Snapshot Persistence Per post_to Captures Followers

When a `post_to` action carries `additional_messages` or `thread_replies`, the snapshot record persisted at submit time SHALL include those followers alongside the existing `text`/`blocks`/`table`/`actions`/`reactions` fields. The button-click and auto-execute delivery paths SHALL replay the primary then the followers in sequence using the same semantics as the top-level batch.

#### Scenario: Snapshot stores followers when present

- **WHEN** a `post_to` action with `additional_messages: [...]` is processed by `submit_response`
- **THEN** the persisted snapshot record contains the followers under the same shape (`additional_messages` field on the snapshot)
- **AND** one snapshot ID is generated for the action and stored on `action._snapshotId`
- **AND** one `post_to` action SHALL correspond to ONE snapshot ID — followers do not get their own snapshot IDs

#### Scenario: Snapshot omits followers when absent

- **WHEN** a `post_to` action has no followers
- **THEN** the persisted snapshot record does NOT include empty `additional_messages` or `thread_replies` fields (no spurious empty arrays)

#### Scenario: Button-click replays additional_messages as top-level posts

- **GIVEN** a `post_to` snapshot persisted with `{ blocks, additional_messages: [m1, m2] }`
- **WHEN** the user clicks the post_to button
- **THEN** the handler posts the primary cross-post to the target channel
- **AND** posts `m1` and `m2` to the same channel as separate top-level messages (no `thread_ts`), regardless of the post_to's own `thread_ts`

#### Scenario: Button-click replays thread_replies threaded under the primary

- **GIVEN** a `post_to` snapshot persisted with `{ blocks, thread_replies: [r1, r2] }`
- **WHEN** the user clicks the post_to button
- **THEN** the handler posts the primary cross-post (capturing returned `ts`)
- **AND** posts `r1` and `r2` with `thread_ts` equal to that returned `ts`

#### Scenario: Nested post_to inside post_to followers is still rejected

- **WHEN** a `post_to` action's `additional_messages[0].actions[0]` is itself a `post_to`
- **THEN** the batch validator rejects with an error stating that nested `post_to` is not supported (the existing nested-post_to rule extends to walk inside post_to followers via the sticky `parentIsPostTo` flag)
- **AND** the error path identifies the offending location

### Requirement: Tool Description Names Explicit-Request Use Cases

The schema descriptions for `additional_messages` and `thread_replies` (both top-level and inside `post_to`) SHALL begin with explicit "ONLY use when the user explicitly asks for multiple messages" language. They SHALL describe each as defaulting to a single response. They SHALL NOT describe these fields as generic message-splitting tools or imply that Claude should reach for them on its own initiative.

#### Scenario: additional_messages description leads with explicit-request restriction

- **WHEN** the schema for `additional_messages` is built (top-level or inside `post_to`)
- **THEN** the description states the field's purpose ("additional top-level channel messages") and the explicit-request restriction ("ONLY use when the user explicitly asks")
- **AND** notes that the default is a single response in `blocks`

#### Scenario: thread_replies description leads with explicit-request restriction

- **WHEN** the schema for `thread_replies` is built (top-level or inside `post_to`)
- **THEN** the description states the field's purpose ("threaded replies under the primary") and the explicit-request restriction
- **AND** notes that the default is a single response in `blocks`

### Requirement: Channel-Following Seed Field on Top-Level Destinations

`post_to` actions and `deliver_to` entries SHALL accept an optional `channel_attention_level` field (`"high" | "medium" | "low"`) that seeds an ephemeral channel-conversation rule when the destination is a top-level channel post. The schema SHALL NOT accept `"always"`. The destination's `creation_context` SHALL also be stored on the ephemeral rule as its `creationContext`.

#### Scenario: Field sits beside the thread-engagement fields

- **WHEN** the `post_to` / `deliver_to` schema is built
- **THEN** `channel_attention_level` sits alongside the per-destination thread-engagement fields (`attention_level`, `creation_context`, `default_delivery_mode`)
- **AND** its description SHALL contrast the two dials (destination thread vs channel window)

#### Scenario: Stored creationContext reaches the turn and the judge

- **GIVEN** `creation_context` is required on every `post_to` action and `deliver_to` entry per those specs
- **WHEN** an ephemeral rule is seeded from a destination
- **THEN** its `creationContext` is surfaced to both the responding turn and the pre-analysis judge

#### Scenario: Seed on top-level post_to

- **WHEN** Claude issues a `post_to` action with a `channel`, a `creation_context`, no `thread_ts`, and `channel_attention_level: "medium"`
- **AND** the post is delivered
- **THEN** an ephemeral rule is created for that channel at `medium` carrying the `creationContext`

#### Scenario: Seed on top-level deliver_to entry

- **WHEN** a scheduled run's `deliver_to` entry targets a channel with no `thread_ts` and carries a `creation_context` and `channel_attention_level: "low"`
- **AND** the entry is delivered
- **THEN** an ephemeral rule is created for that channel at `low` carrying the `creationContext`

#### Scenario: Always rejected at schema level

- **WHEN** Claude passes `channel_attention_level: "always"`
- **THEN** schema validation fails and Claude retries with a permitted level

### Requirement: Channel Attention Reframe Field on Channel-Reply Turns

`submit_response` SHALL expose an optional `channel_attention_level` field (`"high" | "medium" | "low" | "off"`) only on turns triggered by `channelReply`. Setting it SHALL mutate (or with `"off"`, delete) the channel's ephemeral rule; omitting it SHALL leave the rule untouched. It SHALL be independent of the existing `attention_level` field, and both SHALL be settable on the same turn.

#### Scenario: Field hidden outside channel-reply turns

- **WHEN** a turn is triggered by a DM, @mention, reaction, thread reply, or scheduled run
- **THEN** the `submit_response` schema does not include `channel_attention_level`

#### Scenario: Both dials on one turn

- **WHEN** a `channelReply` turn submits with `attention_level: "high"` and `channel_attention_level: "low"`
- **THEN** the anchor session's thread dial becomes `high` and the ephemeral rule's level becomes `low`

### Requirement: Formatting-Error Attach Hint

When `submit_response` validation fails with at least one formatting-class error (per-message blocks, table, or length-budget errors from the single-message validator) AND the `response-rendering` topic is not attached to the session (neither pre-attached nor attached mid-session), the error result SHALL append a single hint line directing Claude to call `attach_integration("response-rendering")` to load the formatting rules before retrying.

#### Scenario: Formatting failure without topic hints

- **GIVEN** a scheduled session without `response-rendering` attached
- **WHEN** `submit_response` fails validation with an invalid-blocks error
- **THEN** the error result includes the attach hint alongside the collected validation errors

#### Scenario: Mixed formatting and action errors still hint

- **GIVEN** a session without `response-rendering` attached
- **WHEN** `submit_response` fails validation with both an invalid-blocks error and an unresolved action intent ref
- **THEN** the error result includes the attach hint alongside all collected errors

#### Scenario: Action-only failure never hints

- **GIVEN** a session without `response-rendering` attached
- **WHEN** `submit_response` fails validation with only an unresolved action intent ref
- **THEN** the error result contains no attach hint
- **AND** the same holds for any failure whose errors are all action-class (unresolved intent refs, channel/routing errors)

#### Scenario: Attached session gets no hint

- **GIVEN** a session where `response-rendering` is attached
- **WHEN** `submit_response` fails validation with a table error
- **THEN** the error result contains the validation errors without the attach hint

#### Scenario: Topic attached mid-session gets no hint

- **GIVEN** a session that did not pre-attach `response-rendering`
- **AND** Claude called `attach_integration({ name: "response-rendering" })` successfully earlier in the session (an instructions-only topic, no MCP server)
- **WHEN** `submit_response` fails validation with a table error
- **THEN** the error result contains the validation errors without the attach hint
- **AND** a topic counts as attached mid-session once `attach_integration` succeeded for it, whether or not an MCP server backs it

### Requirement: One-Shot Warning on Every submit_response Error

Every error result returned by `submit_response` SHALL carry a fixed reminder stating that the tool is one-shot — that the next call which validates is what the user sees — and that probe, test, or placeholder payloads must never be sent.

The reminder SHALL be carried as its own field on the error object, leaving the existing `error` string and the `details` array (when present) unchanged, and SHALL be appended uniformly on every error path.

#### Scenario: Validation failure carries the reminder

- **WHEN** `submit_response` returns a validation error
- **THEN** the error result includes the one-shot reminder field
- **AND** the `error` string itself is unchanged, so error-shape assertions and single-error string matching continue to hold

#### Scenario: Aggregated batch failure carries the reminder

- **WHEN** `submit_response` returns `{ error: "invalid_batch", details: [...] }`
- **THEN** the error result includes the one-shot reminder field
- **AND** the `details` array is unchanged

#### Scenario: Gate rejections carry the reminder

- **WHEN** `submit_response` is refused by the pending-input gate or the required-tools gate
- **THEN** the returned error result includes the one-shot reminder field

#### Scenario: Delivery failure carries the reminder

- **GIVEN** a call whose validation passed
- **WHEN** the deliver callback fails and the tool returns `{ error: "delivery_failed", details: ... }`
- **THEN** the error result includes the one-shot reminder field

#### Scenario: Successful calls carry no reminder

- **WHEN** `submit_response` succeeds, whether by delivering or by skipping
- **THEN** the result contains no reminder field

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
