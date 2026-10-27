# Tasks

## 1. Slack check

- [x] 1.1 In Block Kit Builder (message surface), build header + section + a non-collapsible container titled with `rich_text_title` "🔮 Enigmas", whose children are a section, a context, an `actions` block with two buttons, a divider and a context. Verify: Builder accepts it and the buttons render inside the container. If it refuses `actions` children, stop and update design.md Decision 5 and the `trivia-question-layout` spec before continuing.

## 2. Façade helper

- [x] 2.1 Re-export `toRichTextWithEmoji` from `src/slack/richText.ts` in `src/plugins-sdk/sdk.ts`, add it as a `ClackSdk` member wired in `src/plugins-sdk/internal/factory.ts`, and add it to the trivia `createFakeSdk` (`src/plugins/trivia/testHelpers.fakeSdk.ts`) as the real function. Verify: `src/plugins-sdk/sdkHelpers.guard.test.ts` passes, and `npm run typecheck:external-plugin` passes.

## 3. Setting and stamp

- [x] 3.1 Add `questionLayout?: "card" | "container"` to the workspace `TriviaConfig` (`core/configTypes.ts`) with a `DEFAULT_QUESTION_LAYOUT = "card"`, parse it in the workspace config parser (field-named error on any other value), and add `resolveQuestionLayout(workspace)` in `domain/questionLayout.ts`. Verify: parser tests for absent, `"container"` and `"grid"`; resolver tests for absent and set.
- [x] 3.2 Add `questionLayout` to `set_workspace_config` (set, null clears, description names both values and the card default) and surface it in `list_games` `workspaceDefaults` when set. Verify: `setWorkspaceConfig.test.ts` and `listGames.test.ts` cases for set, clear and absent.
- [x] 3.3 Add `questionLayout?: "container"` to `TriviaQuestion` (`core/types.ts`) and its permissive record schema. `post_questions` stamps it from `resolveQuestionLayout` next to `tagPlayers`, and stores nothing for card. Verify: `postQuestions.test.ts` asserts the stamp in container mode and its absence in card mode.

## 4. Renderer

- [x] 4.1 Add `renderQuestionMessage(question, base, { inside, below })` in `tools/questions/questionLayout.ts`:
  - card layout returns `[...base, ...inside, ...below]`;
  - container layout replaces the `card` with a non-collapsible, default-width container: `rich_text_title` from the façade's `toRichTextWithEmoji(card.title.text)`, the card subtitle, then children = body `section`, the blocks after the card, and `inside`;
  - it falls back to card layout with a `logger.warn` naming the question when there is no card or more than 10 children.

  Verify: `questionLayout.test.ts` covers:
  - card layout identity;
  - the posted container (header and warm-up stay above);
  - the topical subtitle;
  - image, worth line and inline hint inside, in order;
  - `inside` and `below` placement;
  - the no-card fallback;
  - the 11-children fallback.
- [x] 4.2 Use the renderer in `post_questions` for the posted message (`postedBlocks` stays the card-form blocks). Verify: `postQuestions.test.ts` asserts the posted blocks are the rendered container in container mode, and that card mode is byte-identical to the blocks it posts today.
- [x] 4.3 Use the renderer in `resolveLiveOrLockedCard` (`freeform/roster.ts`): the roster divider, roster and lock notice go in `inside`, and the stripped buttons are removed before rendering. Verify: roster tests cover a live container question (the container ends with buttons, divider, roster) and a locked one (no buttons, then notice, divider, roster), and card-mode expectations are unchanged.
- [x] 4.4 Use the renderer in `editRevealIntoCard` and `editInvalidatedIntoCard` (`revealCards/editCard.ts`): footer, narrative, post-game buttons and invalidated notice go in `below`. Verify: `editCard` tests cover a revealed container question (container holds statement + closer, no buttons; footer, narrative, buttons below) and an invalidated one, and card-mode expectations are unchanged.

## 5. Fixes

- [x] 5.1 Change the `post_questions` `blocks` description and the FOUR-BLOCK layout text in `prompts/scheduledPrompts.ts` to say the tool adds the answer buttons after the closer. Verify: `grep -rn "between your card" src/plugins/trivia` finds nothing, and the prompt tests pass.
- [x] 5.2 In the `post_questions` pre-flight, compose each item's message with the renderer and refuse the whole batch when any item exceeds 50 blocks (a container counts 1 plus its children), naming the item and its count. Verify: `postQuestions.test.ts` cases for 49 authored blocks plus a worth line refused at 51 with no post and no record change, and a 12-block item posted.
- [x] 5.3 In `set_reveal_narrative`, run `validateBlocks` on `revealBlocks` and return the errors without storing. Verify: `setRevealNarrative.test.ts` cases for a 3500-char section refused with the record unchanged, and a valid narrative stored.

## 6. Verification

- [x] 6.1 Run `npm run check`. Verify: exit code 0.
- [x] 6.2 Run `openspec validate trivia-question-container-layout --strict`. Verify: it reports the change as valid.

## Workflow follow-up

- Live check after the coordinator deploys, with `questionLayout: "container"` set on a test game's workspace:
  - a posted question renders as a container with its buttons inside;
  - answering, lock and reveal repaint correctly;
  - a card question posted before the flip still reveals as a card;
  - check desktop and mobile.
- Archive with `/opsx:archive` in the same commit as the implementation.
