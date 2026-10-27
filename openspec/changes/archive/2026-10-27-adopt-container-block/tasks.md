# Tasks

## 1. Prerequisite

- [x] 1.1 Confirm `package.json` on `main` has `@slack/types` ^3.2.0 and `@slack/web-api` ^8.2.0 (`git log -1 -- package.json`), that `node_modules` matches (`npm ls @slack/types`), and that `ContainerBlock` is exported from `@slack/types`. Verify: `npm run typecheck` passes.

## 2. Schema

- [x] 2.1 In `src/slack/blockSchema.ts`, add the container child-block union (`divider`, `header`, `section`, `context`, `image`, reusing the existing member schemas, with its own `.meta({ id })` and a custom union error naming the allowed child types, with `actions` and `markdown` hints) and the container block schema (`title: string`, optional mrkdwn `subtitle`, `child_blocks`, `is_collapsible`, `default_collapsed`, `width` enum, `has_header_divider`; no `.default()`, no `z.record`). Add `container` to `BlockSchema`, the `Block` union (an authored container type: title string, Slack's other fields) and `ALLOWED_BLOCK_TYPES`. Verify: `src/slack/blockSchema.test.ts` cases for a valid container, a nested container, an `actions` child and a `markdown` child (error text names the allowed child types and the hint).

## 3. Preparation, validation, text extraction

- [x] 3.1 In `src/slack/richText.ts`, add a builder beside `toRichText` that turns a string into a one-section rich-text block, with `:name:` tokens as `emoji` elements and the rest as `text` elements. Verify: `src/slack/richText.test.ts` covers plain text, Unicode emoji, a `:rocket:` token, and adjacent and trailing tokens.
- [x] 3.2 In `src/slack/blockPrepare.ts`, add `prepareContainer`:
  - it prepares each child through the same per-block preparation as `prepareBlocks` (sections may split);
  - it converts the mrkdwn subtitle;
  - it replaces `title` with a `rich_text_title` from the 3.1 builder.

  Verify: `src/slack/blockPrepare.test.ts` covers child markdown conversion, a child section split, the title replaced by `rich_text_title`, passthrough of `is_collapsible`/`default_collapsed`/`width`, and `has_header_divider` on a non-collapsible container.
- [x] 3.3 In `src/slack/blockValidate.ts`, let the per-type validators take a path prefix (as `ValidateCardOpts` does for carousel cards). Add `validateContainer` (title 1–150, subtitle ≤150, 1–10 children, each child through its existing validator), and count a container as `1 + child_blocks.length` in the total-block check. Verify: `src/slack/blockValidate.test.ts` covers:
  - an empty title, a 151-char title and a 170-char subtitle;
  - 0 and 11 children;
  - a child header over its limit (path `blocks[i].child_blocks[j]`);
  - 45 top-level blocks with a 6-child container rejected at 51;
  - a 3500-char child section rejected by the section limit, with a child path.
- [x] 3.4 In `src/slack/blockText.ts`, include the container title, subtitle and children's text in `extractDisplayText`. Verify: a `src/slack/blockText.test.ts` case for a container with one child section.
- [x] 3.5 Run `npm run test -- src/tools/servedToolSchemas.integration.test.ts` to confirm `submit_response` still lists and accepts generated args with the container in its schema, and that the schema `$ref`s the container and child definitions instead of inlining them.

## 4. Tool descriptions and instructions

- [x] 4.1 Update the curated-subset lists in `src/tools/presentation/submitResponse.ts` (the `blocks` description) to include `container`. Verify: `src/tools/presentation/submitResponse.test.ts` still passes, and a test asserts the description names `container`.
- [x] 4.2 Document the container in `data/default_configuration/user/topics/response-rendering/block-kit-formatting.md`:
  - the shape: title string, subtitle, allowed children, 10-child cap, limits;
  - when to use it: collapsed secondary detail (sources, raw output, breakdowns) under a short answer, grouping related blocks;
  - restraint: never for a single short answer.

  Add `container` to the subset lists in `submit-response-rendering.md` and `slack-formatting.md`. Verify: `grep -n container` shows each file updated, and the instruction-file tests pass.

## 5. Home Tab Workers containers

- [x] 5.1 Add EN/FR strings in `src/i18n/strings/en.ts` and `fr.ts`:
  - per-count subtitle fragments (idle, busy, initializing, quarantined, failed, queued, and active for disposable mode), each with a Unicode emoji, not a `:shortcode:`;
  - the overflow "N more" text.

  Remove the `home.workers.counts` key from both files: the compact formatter replaces it. Verify: the i18n parity test passes, and `grep -rn "home.workers.counts" src` finds nothing. (Shipped in `052005f4`.)
- [x] 5.2 Move the Workers section into a new `src/slack/workersHomeTab.ts`, mirroring `src/slack/userSkillsHomeTab.ts`. `homeTab.ts` imports `buildWorkersSection` from it and keeps passing its `HomeTabDeps`.
  - Add a compact counts formatter (non-zero counts only, defensively truncated to 150 chars) and `buildRepoContainer`, typed with `ContainerBlock` from `@slack/types`, not a local interface.
  - Reusable mode groups worker and queued lines per repo (`snapshot.byRepo`); disposable mode groups the flat active-change list by `ActiveWorker.repo`, each into a container.
  - Keep the header, the tester-runs line and the empty states unchanged.
  - Collapse a container unless the repo has a quarantined or failed worker, or a failed active change.
  - On overflow, show 9 urgent-first lines plus an "N more" line.

  Verify: a new `src/slack/workersHomeTab.test.ts` covers:
  - two repos;
  - disposable grouping, with an active/failed subtitle;
  - the subtitle with only non-zero counts;
  - all six counts at three digits within 150 chars;
  - quarantined → expanded with the Discard button inside;
  - failed-only → expanded with no Discard button;
  - a failed active change → expanded (disposable);
  - busy-only → collapsed;
  - 14 lines → 10 children with the quarantined line visible;
  - the empty state with no container.

  The existing Workers tests in `src/slack/homeTab.test.ts` move there. (Shipped in `052005f4`.)
- [x] 5.3 Turn the overflow "N more" line into a `section` whose accessory is a "View all" button carrying the repo, and add EN/FR strings for the button, the modal title and the "N more not shown" line. Add tests the 5.2 work didn't cover: the six-count subtitle within 150 chars in FR, and 11 quarantined → 9 visible plus "2 more". Add a line-list builder to `src/slack/workersHomeTab.ts`: one repo's lines, uncapped by the container limit, cut at Slack's 100-block modal limit with a localized "N more not shown" line. Export `buildWorkersModalView(repo)` from `src/slack/homeTab.ts`, beside `buildInvestigationsModalView`, wrapping that list with the existing private `wrapListModal`. Register the "View all" action in a new `src/slack/handlers/workersHomeActions.ts`, mirroring `userSkillsHomeActions.ts`, wired where the other Home Tab action modules are registered. The handler re-checks dev+ role server-side, reads the live state, and calls `views.open`. Verify:
  - builder tests in `src/slack/workersHomeTab.test.ts` cover both pool modes, the Discard buttons on quarantined lines, and the 100-block cut;
  - a `buildWorkersModalView` case in `src/slack/homeTab.test.ts`;
  - `src/slack/handlers/workersHomeActions.test.ts` uses `createSlackAppMock()`/`createBlockActionArgs()` and asserts `views.open` is called with the repo's full list;
  - a member's click is refused with no `views.open` call.

## 6. Verification

- [x] 6.1 Run `npm run check` (all type-checks, lint, format, full test suite). Verify: exit code 0.
- [x] 6.2 Run `openspec validate adopt-container-block --strict`. Verify: it reports the change as valid.

## Workflow follow-up

- Live check after the coordinator deploys:
  - a DM answer with a collapsed container renders on desktop and mobile;
  - the Workers section renders per-repo containers;
  - optionally, whether Slack counts container children toward the block limits (design Open Question).
- Archive with `/opsx:archive` in the same commit as the implementation.
- Follow-up change: trivia question/reveal layout on containers.
