# Proposal

## Why

An image question's card points at the upstream URL the image-search plugin returned, so Slack fetches that image every time it validates the message: on the post and on every repaint. In a live round, the reveal repaint of an album-cover question was rejected with `invalid_blocks` twice and accepted unchanged two minutes later. Its Cover Art Archive URL redirects twice before reaching archive.org. The card kept its answer buttons, and `refresh_question_cards` still reported it as `edited`, because the card editor swallows `chat.update` failures. Hosting the image on Slack takes the upstream host out of every post and repaint. Reporting failed edits makes the next failure visible.

## What Changes

- **`post_questions` hosts question images on Slack.** Before posting a batch, it downloads each image block's upstream image, uploads it to Slack without sharing it to any channel, and replaces the block's `image_url` with a `slack_file: { id }` reference. It does this for every image source plugin (Wikimedia Commons, Cover Art Archive, TMDB, Brave). The stored `postedBlocks` carry the reference, so every later repaint (roster, lock, reveal, invalidation) reuses the Slack-hosted file without fetching from upstream again.
- **Fallback to the upstream URL.** When a download or upload fails, or the image is not a format Slack renders from `slack_file` (png, jpeg, gif), the block keeps its `image_url` and posts as it does today; the failure is logged.
- **The upload hides the subject.** The uploaded file gets a neutral name (`trivia-<questionId>.<ext>`), so the upstream filename no longer appears on hover.
- **Failed card edits are reported.** `editRevealIntoCard` and `editInvalidatedIntoCard` log the failure, including Slack's `response_metadata.messages`, and rethrow it. `refresh_question_cards` lists the card in `errors`, not in `edited`.
- **Skipped cards are reported apart.** A card skipped for a missing `postedBlocks` or `messageLink` is listed in a new `skipped` field, not in `edited`.

## Capabilities

### New Capabilities

<!-- none -->

### Modified Capabilities

- `trivia-visual-questions`: replace "Image block built from media.url without Slack re-hosting" with a requirement that `post_questions` hosts each image block on Slack and falls back to the upstream URL.
- `trivia-question-posting`: the image-block requirement no longer says Slack fetches `media.url`, and "post_questions never re-hosts images" is removed.
- `trivia-card-projection`: `refresh_question_cards` reports `chat.update` failures in `errors` and skipped cards in `skipped`; `edited` lists only cards Slack accepted.
- `trivia-reveal-cards`: a failed reveal edit is logged with Slack's detail and reported by `refresh_question_cards`; the reveal payload still returns. The preserved-body scenario also names the image block, which `postedBlocks` already carries.

## Impact

- **Code (trivia plugin):** `tools/questions/postQuestions.ts` (`fetchImage` and `uploadImage` methods on `PostQuestionsSlackDeps`, and the per-batch hosting step before the post loop); a new `tools/questions/hostImages.ts` for the download, format check and block rewrite; `revealCards/editCard.ts`; `tools/reveal/refreshQuestionCards.ts`; `tools/reveal/computeAnswers.ts` (the `updateMessage` comment); the canonical fake in `testHelpers.fakeSdk.ts`.
- **Docs:** `docs/trivia.md` and `docs/image-search-contract.md`, which say trivia posts `media.url` directly.
- **Slack:** `files.uploadV2` with no `channel_id`, as `gemini-image` already does. `files:write` is already a required scope; no manifest change, no reinstall.
- **Data:** none. The hosted file id lives only inside `postedBlocks`; question records gain no field. Questions already posted keep their upstream URL.
- **Image-search plugins:** unchanged. Their `imageUrl` stays the source `post_questions` downloads from.
