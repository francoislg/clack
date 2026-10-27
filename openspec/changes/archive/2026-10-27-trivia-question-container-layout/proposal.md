# Proposal

## Why

A trivia question posts as a Slack `card` with its closer, roster and answer buttons stacked below it, so the question's parts read as separate blocks. Slack's `container` block can hold the category, question, closer, answer buttons and live roster as one titled group. The owner wants that layout as an option, and wants questions already posted as cards to keep working when the option changes.

## What Changes

- A workspace setting `trivia.questionLayout: "card" | "container"` (default `"card"`), settable with `set_workspace_config` and shown in `list_games` workspace defaults. One switch for every game; no game, season or slot tier.
- `post_questions` stamps the resolved layout on each question record (`questionLayout`, stored only when `"container"`; absence reads as `"card"`). Every later repaint of that question renders from the stamp, never from live config:
  - answer clicks and freeform submissions (the live roster);
  - lock and unlock;
  - the reveal repaint (`refresh_question_cards`);
  - the invalidated repaint.

  So flipping the setting only changes questions posted after the flip.
- In container layout, Claude still authors the same FOUR-BLOCK card. The plugin turns it into a container at render time:
  - the card's title becomes the container title (as `rich_text_title`, so emoji render);
  - the card's subtitle becomes the container subtitle;
  - the card's body becomes a `section` child;
  - the blocks after the card become children: image, closer, worth line, inline hint, answer buttons, live roster and lock notice.

  The header and warm-up stay above the container. The container is not collapsible and uses Slack's default width.
- At reveal, the container keeps the question, its closer and its worth line. The answer buttons are dropped, as today. The results footer, the authored narrative and the post-game buttons go below the container as top-level blocks.
- The stored `postedBlocks` keep today's card form for both layouts, so the code that edits stored blocks keeps working unchanged: `stripAnswerButtons`, `rewriteWorthBlock` and the hint/points insertion.
- The plugin SDK façade exposes `toRichTextWithEmoji` (and the matching `ClackSdk` member), the core builder that turns a string with `:emoji:` tokens into a rich-text block. Plugins can't import `src/slack/`.
- Fixes found while exploring:
  - The question prompt and the `post_questions` `blocks` description say the answer buttons go "between your card and your closer". The code puts them last. Both texts now say what the code does.
  - `post_questions` checks Slack's 50-block limit before adding its own blocks, so it under-counts. It now also checks the message as it will be posted.
  - `set_reveal_narrative` stores authored blocks without checking Slack's block limits. It now runs `validateBlocks` and refuses an invalid narrative.

## Capabilities

### New Capabilities

- `trivia-question-layout`: the card/container layout setting, its per-question stamp, and how each card state (live, locked, revealed, invalidated) renders in each layout.

### Modified Capabilities

- `trivia-question-posting`: `post_questions` checks the composed message against Slack's block limit.
- `trivia-reveal-in-cards`: `set_reveal_narrative` validates the authored blocks against Slack's limits before storing them.
- `plugin-sdk-boundary`: the façade's minimum exports include `toRichTextWithEmoji`.

## Impact

- **Code (trivia plugin):**
  - config types and the workspace parser (`core/configTypes.ts`, `core/configParsers/`);
  - `set_workspace_config` and `list_games`;
  - the question record type (`core/types.ts`);
  - `post_questions`;
  - a new layout renderer next to `tools/questions/cardLayout.ts`;
  - the card rebuilds in `freeform/roster.ts` (`resolveLiveOrLockedCard`) and `revealCards/editCard.ts`;
  - `set_reveal_narrative`;
  - the prompt text in `prompts/scheduledPrompts.ts`.
- **Code (core):** `src/plugins-sdk/sdk.ts` and `plugins-sdk/internal/factory.ts`, for the façade export and `ClackSdk` member.
- **Slack:** answer buttons (`actions`) inside a container. Slack's `ContainerBlock.child_blocks` type allows it. A Block Kit Builder check and a live check confirm it before this ships.
- **Data:** one optional field on question records, and one optional workspace config field. No migration: absent means `"card"`.
- **Behavior:** unchanged while the setting stays `"card"`.
