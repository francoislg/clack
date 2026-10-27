# Design

## Context

See proposal.md for why. The current state this design works from:

- Claude authors each question as header, warm-up `section`, `card` (title, optional subtitle, body), optional `image`, closer `context`.
- `post_questions` then adds blocks:
  - `handler.appendActionsBlock` puts the answer buttons last;
  - `applyPointsRendering` and `applyHintRendering` insert before them (`insertBeforeActions`, `tools/questions/cardLayout.ts`).
- The result is stored as `postedBlocks`.
- Every repaint rebuilds from `postedBlocks` and adds blocks after it:
  - `resolveLiveOrLockedCard` (`freeform/roster.ts`) for the live roster and lock;
  - `editRevealIntoCard` and `editInvalidatedIntoCard` (`revealCards/editCard.ts`) for reveal and invalidation.
- Code that edits stored blocks matches top-level blocks only:
  - `stripAnswerButtons` (by `block_id` prefix);
  - `rewriteWorthBlock` (by `block_id`);
  - `insertBeforeActions` (last block).
- Plugins can't import `src/slack/`, so core's `prepareContainer` (title string → `rich_text_title`) isn't available to trivia.

## Goals / Non-Goals

**Goals:**
- One place decides how a question's blocks become a Slack message, for every card state and both layouts.
- Card layout output stays byte-identical.

**Non-Goals:**
- Changing what Claude authors. The prompt keeps the FOUR-BLOCK card.
- Containers in the reveal message (`submit_response`) or the round opener.
- A per-game or per-slot layout.

## Decisions

### 1. `postedBlocks` stays in card form; layout is applied at render time

`post_questions` stores the same card-form `postedBlocks` in both layouts, and a renderer turns them into a container just before each Slack call.

This keeps every stored-block editor (`stripAnswerButtons`, `rewriteWorthBlock`, the points and hint insertion) working on flat top-level blocks. A question's storage never depends on its layout.

- Alternative: store the container form. Rejected because every editor would have to search `child_blocks`, and a card-form question and a container-form question would need two code paths in each editor.

### 2. One renderer, `renderQuestionMessage(question, base, { inside, below })`

The renderer lives in `tools/questions/questionLayout.ts`, next to `cardLayout.ts`. It takes the question (for its id and its stamp), the `base` blocks, and two lists of blocks:
- `inside`: the extra blocks that belong with the question (roster divider, roster, lock notice);
- `below`: the blocks that follow it (results footer, narrative, post-game buttons, invalidated notice).

Card layout returns `[...base, ...inside, ...below]`, which is exactly what each call site builds today. Container layout returns:
- the blocks before the card;
- the container, whose children are the body `section`, the blocks after the card, then `inside`;
- `below`.

`base` is the stored blocks, with the answer buttons already stripped when the caller strips them. Each repaint site (`post_questions`, `resolveLiveOrLockedCard`, `editRevealIntoCard`, `editInvalidatedIntoCard`) passes its additions through the renderer instead of spreading them after `postedBlocks`. That matches the existing "one rendering implementation per card state" rule in `trivia-card-projection`.

### 3. The layout is a workspace knob stamped on the question

- `resolveQuestionLayout(workspace)` returns `workspace.questionLayout ?? "card"`. It has no game tier, as the owner asked.
- `post_questions` stamps `questionLayout: "container"` next to `tagPlayers` when the posted message rendered as a container (`layOutQuestionMessage` reports the layout it produced), and stores nothing for card or a fallback.
- The renderer reads only the stamp. Reading it at render time is what gives the transition period: questions posted before a flip keep their own layout until they're revealed.

### 4. Container title through a façade helper

- The renderer builds `rich_text_title` with `toRichTextWithEmoji`, imported from the SDK façade (also a `ClackSdk` member, as the façade guard requires). The roster and reveal repaints hold no SDK instance, so the renderer imports the façade value rather than taking `sdk`. Core and trivia then share one emoji-token rule.
- The card's title is mrkdwn, and Claude writes it as "<emoji> <Category>". Its text goes into the title unchanged.
- The card's subtitle becomes the container `subtitle`. The body becomes `{ type: "section", text: body }`.
- `is_collapsible` and `width` are left unset: not collapsible, default width.

### 5. Answer buttons inside the container

Slack's `ContainerBlock.child_blocks` type includes `ActionsBlock`. Clack's curated `BlockSchema` doesn't allow `actions` children, but that schema only constrains what Claude authors, and trivia builds its buttons in code. The renderer's output goes straight to `chat.postMessage` / `chat.update` (`postStructuredMessage`, the plugin's `updateMessage`), with no curated validation on the way.

### 6. Fallback to card layout

The renderer falls back to card layout, and logs a warning naming the question, when:
- the stored blocks hold no `card`, or the card has no title (Slack requires a container title);
- or the container would get more than 10 children.

The largest normal container is 9 children: body, image, closer, worth, inline hint, buttons, lock notice, divider, roster. So the fallback only fires when Claude authored extra blocks after the card.

### 7. The three fixes

- **Prompt and description text:** the `post_questions` `blocks` description and `scheduledPrompts.ts` now say the tool adds the answer buttons after the closer.
- **Block count:** after composing each item's message with the renderer, `post_questions` counts its blocks (a container counts 1 plus its children) and refuses the whole batch above 50, in the same pre-flight pass that already runs `validateBlocks`. Composing the message needs the question record, so the pre-flight loads the batch's questions once.
- **Narrative validation:** `set_reveal_narrative` parses `revealBlocks` through `BlockSchema` (as now), then runs `validateBlocks` and returns the errors.

## Risks / Trade-offs

- [Slack may reject `actions` inside a container in a real `chat.postMessage`/`chat.update`, or render it badly on mobile, despite the type allowing it] → Task 1.1 checks a container with buttons in Block Kit Builder before any code. If Slack refuses it, buttons move below the container and the spec changes before implementation.
- [A container question's message differs from its `postedBlocks`] → `postedBlocks` is documented as the card-form base. Nothing reads the live message's block layout except `removePostGameButton`, which edits the post-game `actions` block, and that block stays top-level below the container.
- [The reveal moves results out of the visual group] → This was the owner's choice: results below, which never hits the 10-child cap.

## Migration Plan

- No data migration: an absent stamp means card, and an absent setting means card.
- Ships through the coordinator's deploy with the setting absent, so behavior is unchanged.
- The owner turns it on with `set_workspace_config`.
- Rollback: set `"card"`. Container questions already posted keep rendering as containers until they're revealed, which is still valid.
