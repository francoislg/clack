# Design

## Context

Claude-authored blocks flow through one pipeline shared by `submit_response`, every `post_to` action and `sdk.validateBlocks`:

```
BlockSchema (zod parse) --> validateBlocks --> deliver: prepareBlocks + append action blocks
src/slack/blockSchema.ts    blockValidate.ts           blockPrepare.ts
```

- `BlockSchema` is a discriminated union over the curated types. It carries `.meta({ id: "SlackBlock" })` so the served JSON Schema `$ref`s one definition instead of inlining it ~6 times in the `submit_response` tool schema.
- `prepareBlocks`, `validateBlocks` and `extractDisplayText` (`blockText.ts`) each switch exhaustively on `block.type`, so a new union member is a compile error until all three handle it.
- `card`/`carousel` show how a nested block is handled: carousel children get their own inline schema and are validated by delegating to `validateCard` with a path option.

The Home Tab `buildWorkersSection` (`src/slack/homeTab.ts`) pushes one top-level block per worker, queued request or active change. Its data comes from `getWorkerPoolSnapshot()` and `getActiveWorkers()`, injected through `HomeTabDeps`. Home Tab modals open from buttons handled in `src/slack/handlers/homeTab.ts`.

Findings from the Block Kit Builder spike:
- A `plain_text` container title renders emoji as `:shortcode:`, even with `emoji: true`; `rich_text_title` renders it correctly.
- The builder enforces Home's 100 top-level blocks but accepts 95 top-level blocks plus a container with 10 children.
- A section with a button accessory works inside a container.
- The full six-count subtitle (~170 chars) is rejected by the 150-char limit.

## Goals / Non-Goals

**Goals:**
- One container definition, reused by every surface that validates Claude-authored blocks.
- Container children get exactly the per-block handling (markdown conversion, splitting, limits) they get at the top level.

**Non-Goals:**
- Authoring `rich_text_title` directly or styling title text: the title is a string.
- Collapsing or grouping other Home Tab sections; Workers is the first and only Home use here.
- Relaxing the block count to match Slack's real counting rules (see Open Questions).

## Decisions

### 1. Title is a string; Clack emits `rich_text_title`

Claude authors `title: string`. Preparation builds `rich_text_title` as one `rich_text_section`, splitting `:name:` tokens into `emoji` elements and leaving everything else, Unicode emoji included, in `text` elements. The builder lives in `src/slack/richText.ts` beside `toRichText`, the module that already builds rich-text blocks from strings, not inline in `blockPrepare.ts`.
- Alternative: let Claude author `rich_text_title` itself. Rejected: the verbose nested JSON costs schema size and invites shape errors, for a single-line title.
- Alternative: emit `title: plain_text`. Rejected: it breaks emoji, per the spike.

### 2. A separate child-block union, not recursion into `BlockSchema`

`child_blocks` uses its own discriminated union of `divider`, `header`, `section`, `context` and `image`, reusing the same member schemas. It gets its own `.meta({ id })` so the tool schema stays `$ref`-deduplicated.
- A disallowed child type gets a custom union error naming the allowed child types, with targeted hints: `actions` points at the top-level `actions` field, and `markdown` suggests a mrkdwn `section`.
- Alternative: recurse into `BlockSchema` and reject the bad types in `validateBlocks`. Rejected: the served schema would advertise nested containers and markdown children as valid, and `z.lazy` recursion is a risk for the Agent SDK's schema conversion, which `servedToolSchemas.integration.test.ts` guards.

### 3. Reuse the per-block preparers and validators for children

- `prepareContainer` runs the children through the same per-block preparation as `prepareBlocks`, so a section can split. It converts the subtitle like a card's mrkdwn fields.
- `validateContainer` checks the title (1–150), the subtitle (≤150) and the child count (1–10), then validates each child with the existing per-type validator. The validators take a path prefix, as the carousel's cards do with `ValidateCardOpts`, so errors read `blocks[3].child_blocks[2]`.
- `submit_response` validates the blocks as Claude authored them and prepares them at delivery. A child section over 3000 characters is rejected by the section limit, and markdown conversion never lengthens text, so preparation never pushes a validated container past 10 children.

### 4. Children count toward the 50-block message limit

The total-block check counts each container as `1 + child_blocks.length`. The builder suggests Slack counts only top-level blocks, but the builder's schema isn't Slack's server, and a rejected `chat.postMessage` is far worse than a slightly early validation error. Relaxing it later is a one-line change.

### 5. Workers: one builder for both pool modes

Visibility is unchanged: the Workers section shows to dev and above, and the "Discard & restore" action stays admin-gated server-side. The Workers section moves out of the 2,900-line `homeTab.ts` into `src/slack/workersHomeTab.ts`, as `userSkillsHomeTab.ts` already does for skills. Lines are grouped per repo:
- reusable: workers, then queued requests, already grouped by `snapshot.byRepo`;
- disposable: active changes. Grouping by `ActiveWorker.repo` is new; that list is flat today.

A shared `buildRepoContainer(repo, lines, counts)` sets:
- the title;
- the subtitle, from a compact formatter that joins only non-zero counts through per-count `t()` keys. Reusable mode counts the six pool states already on `WorkerPoolRepoSnapshot`. Disposable mode counts two: failed changes, and active ones (every other `ChangeStatus` shown in the list), which avoids a per-`ChangeStatus` breakdown nobody needs at a glance. Each fragment uses a Unicode emoji rather than a `:shortcode:`, which keeps six three-digit counts well under 150 characters in both languages; the formatter still truncates defensively.
- `is_collapsible: true`;
- `default_collapsed`, set to whether no line needs attention (a quarantined or failed worker, or a failed active change).

Overflow:
- Lines are sorted urgent-first (quarantined, failed) when there are more than 10.
- The container keeps 9 lines plus a final `section` (localized "N more") whose accessory is a "View all" button carrying the repo in its `value`. Urgent lines beyond the first 9 go to the modal too.
- The action lives in `src/slack/handlers/workersHomeActions.ts`, as `userSkillsHomeActions.ts` does. It re-checks the dev+ role and re-reads the live state.
- It opens a modal from `buildWorkersModalView(repo)`, exported by `homeTab.ts` beside the other `*ModalView` builders so it reuses the private `wrapListModal` helper without an import cycle. The modal reuses the line builders from `workersHomeTab.ts` and stops at Slack's 100-block modal limit with a localized "N more not shown" line.

Alternative considered: fold idle workers into one summary line instead of a modal. Rejected: it hides branch and last-used details that are the point of the list, and it still overflows with many busy workers.

### 6. Home Tab blocks are typed from `@slack/types`

`ContainerBlock` comes from `@slack/types` ^3.2.0, so the Home Tab code builds the block with Slack's own type. No local interface is needed.

## Risks / Trade-offs

- [Slack's server may count container children toward Home's 100-block limit, as Decision 4 assumes for messages] → The Workers containers add 1 block per repo over today's count, which already includes every line. The worst case is the same budget as today plus the repo count, not a new overflow.
- [Older Slack clients may not render `container`] → The plain-text fallback carries the content for messages. Verify on desktop and mobile during the live check, before the trivia follow-up depends on it.
- [`:name:` tokens in a title that aren't real emoji] → They render as Slack shows an unknown emoji. That's the same outcome as in mrkdwn, so it's acceptable.
- [Claude overusing containers for short answers] → The response-rendering docs set a restraint rule: a container only for genuinely secondary or grouped content, default collapsed only for secondary detail.

## Migration Plan

- Lands after the `thread-working-status` commit that bumps `@slack/types` to ^3.2.0 and `@slack/web-api` to ^8.2.0.
- No data, config, scope or manifest change.
- Ships through the coordinator's deploy. Rollback is a redeploy of the previous image.

## Open Questions

- Does Slack's server count container children toward the 50/100-block limits? The live check after deploy answers it; if not, Decision 4's count can be relaxed without changing the spec's authoring rules.
