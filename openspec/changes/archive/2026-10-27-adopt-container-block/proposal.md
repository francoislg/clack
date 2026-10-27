# Proposal

## Why

`@slack/types` 3.2.0 types Slack's `container` block: a titled, optionally collapsible card that groups up to 10 child blocks. Clack can't author it today. Claude has no way to fold secondary detail (sources, raw output, a breakdown) under a short answer. The Home Tab Workers section grows one top-level block per worker and per queued request, the last unbounded section on a view capped at 100 blocks. A Block Kit Builder mock showed both rendering cleanly with containers.

## What Changes

- `container` joins the curated block subset Claude may author in `blocks` on `submit_response` and every `post_to` action (and on the plugin SDK's block validation, which uses the same subset).
- The authored container takes a required plain `title` string, an optional mrkdwn `subtitle`, a required `child_blocks` array, and the optional `is_collapsible`, `default_collapsed`, `width` and `has_header_divider`. Clack always delivers the title as `rich_text_title`, because a `plain_text` title renders emoji as literal `:shortcode:` text.
- Children are limited to `divider`, `header`, `section`, `context` and `image`: no nested container, no `markdown`, `card` or `carousel`, and no buttons (actions stay on the top-level `actions` field).
- Validation enforces 1–10 children, title and subtitle ≤ 150 chars, every child's own limits, and counts children toward the 50-block message limit. Preparation converts markdown inside the subtitle and the children exactly as it does for top-level blocks.
- The response-rendering topic documents when a container helps (collapsed secondary detail, grouped related blocks) and when it doesn't (a single short answer).
- The Home Tab Workers section renders one container per repo: title = repo, subtitle = that repo's non-zero counts, collapsed unless a worker in it is quarantined or failed. A repo whose lines exceed the 10-child cap shows the most urgent lines plus a "View all" button that opens a modal listing every line for that repo.
- Out of scope: the trivia question/reveal layout (a follow-up change), `raw_number` table cells, and the `agents.conversations.*` code-channel API.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `clack-tool-response`: the curated block subset gains `container`, with its authoring shape, child-type rules, validation limits and preparation.
- `home-tab`: the Workers section groups its lines into one collapsible container per repo, with a modal for repos that exceed the child cap.
- `worker-pool`: "Pool Visibility in Home Tab" describes the pool as per-repo containers.
- `changes-workflow`: "Worker Visibility" describes active changes and pool state as per-repo containers.

## Impact

- **Code:** `src/slack/blockSchema.ts` (container + child-block schemas, `Block` union, `ALLOWED_BLOCK_TYPES`), `src/slack/blockValidate.ts`, `src/slack/blockPrepare.ts`, `src/slack/blockText.ts`, the `submit_response` tool descriptions (`src/tools/presentation/submitResponse.ts`), `src/slack/richText.ts` (emoji-aware rich-text builder), a new `src/slack/workersHomeTab.ts` (the Workers section, moved out of `src/slack/homeTab.ts`), `buildWorkersModalView` in `src/slack/homeTab.ts`, a new `src/slack/handlers/workersHomeActions.ts` for the "View all" modal, and EN/FR strings in `src/i18n/strings/` (the `home.workers.counts` key is replaced by per-count keys).
- **Instructions:** `data/default_configuration/user/topics/response-rendering/` (`block-kit-formatting.md`, `submit-response-rendering.md`, `slack-formatting.md`).
- **Dependencies:** needs `@slack/types` ^3.2.0 and `@slack/web-api` ^8.2.0. The `thread-working-status` change does that bump; this change lands after it.
- **Plugins:** `sdk.validateBlocks` accepts containers, with no plugin change required. Trivia keeps its card layout until the follow-up change.
- **Slack:** no new scope, event or manifest change.
- **Verification:** the prod VM is the only instance, so the live check happens after a coordinated deploy.
