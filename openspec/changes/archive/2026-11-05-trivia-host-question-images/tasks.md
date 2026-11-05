# Tasks

## 1. Report failed card edits

- [x] 1.1 In `src/plugins/trivia/revealCards/editCard.ts`, make `editRevealIntoCard` and `editInvalidatedIntoCard` return `"edited" | "skipped"`. On a `chat.update` failure, rethrow an `Error` naming the question id, Slack's error, and `response_metadata.messages` read from the error's `data` through a permissive zod schema. Update the file header comment to say what the editors do now. Verify with `editCard.test.ts` cases: success returns `"edited"`, a missing `postedBlocks`/`messageLink` returns `"skipped"` without calling `updateMessage`, and a rejected `updateMessage` (with and without `data.response_metadata.messages`) rejects with a message carrying the detail.
- [x] 1.2 In `src/plugins/trivia/tools/reveal/refreshQuestionCards.ts`, push a card to `edited` only on `"edited"`, to a new `skipped` list (present only when non-empty) on `"skipped"` or a null `resolveLiveOrLockedCard`, and let the existing catch put editor throws in `errors`. Update the `RevealSlackDeps.updateMessage` comment in `tools/reveal/computeAnswers.ts`. Verify with `refreshQuestionCards` tests (including the `Q1`/`Q2`/`Q3` case where `Q2`'s update fails: `Q2` in `errors`, `Q1` and `Q3` in `edited`): a rejected `updateMessage` lands in `errors` and not in `edited` while its siblings are still edited, and a legacy row lands in `skipped`.

## 2. Host question images on Slack

- [x] 2.1 Add `fetchImage(url)` and `uploadImage({ filename, data })` to `PostQuestionsSlackDeps` in `src/plugins/trivia/tools/questions/postQuestions.ts`, implement them in `defaultPostQuestionsSlackDeps`, and add both to the canonical fake in `src/plugins/trivia/testHelpers.fakeSdk.ts`.
  - `fetchImage`: `fetch` on `https:` URLs to public hosts only, at most 5 redirects followed manually with each hop re-checked, a 10 s abort timer, png/jpeg/gif only, at most 5 MB (checked on `content-length`, then counted while the body streams in).
  - `uploadImage`: `filesUploadV2` with no `channel_id`, returning `files[0].files[0].id` or null.

  Verify with unit tests for both default implementations in a new `src/plugins/trivia/tools/questions/postQuestions.slackDeps.test.ts`, mocking `fetch` and the Slack client at the boundary: a redirect, a redirect to a private host, too many redirects, an `http:` URL, a non-image type, webp, an oversize body and a timeout for `fetchImage`; no `channel_id` and the id path for `uploadImage`.
- [x] 2.2 Create `src/plugins/trivia/tools/questions/hostImages.ts` with `collectImageUrls`, `hostImages` (distinct URLs uploaded once in parallel, filename `trivia-<questionId>.<ext>`, each failure logged as a warning naming the question and reason and left out of the result) and the pure `rewriteImageBlocks` (top-level `image` blocks with a hosted `image_url` become `slack_file: { id }`, keeping `alt_text` and `title`). Add `hostImages.test.ts` with the deps mocked, covering: rewrite, untouched blocks without images or already on `slack_file`, a URL shared by two items uploaded once (both rewritten to the same id), an oversize image, and each fallback (download error, unsupported type, upload error, null id).
- [x] 2.3 Call the hosting step in `post_questions` after the pre-flight checks and before the post loop, over unposted items only, and post and store the rewritten blocks (`postedBlocks` carries `slack_file`). Verify with `postQuestions.test.ts`: all uploads finish before the first `postBlocks`, the posted and stored blocks carry `slack_file`, an already-posted item triggers no upload, a fallback still posts the item with `image_url`, and the container layout puts the `slack_file` image inside the container.
- [x] 2.4 Update the parts of `docs/trivia.md` and `docs/image-search-contract.md` that say trivia posts `media.url` directly, to say that `post_questions` hosts it on Slack and falls back to the URL. Verify by reading both docs for a leftover claim that Slack fetches `media.url` at render time.

## 3. Verify

- [x] 3.1 `npm run check` passes (type-checks, lint, format, full suite, including the plugin boundary guard).
- [x] 3.2 `openspec validate trivia-host-question-images --strict` passes.
- [ ] 3.3 Live check after deploy: an image round posts with Slack-hosted images (no stray file message in the channel, no upstream filename on hover), and its answer, lock and reveal repaints all succeed with `refresh_question_cards` reporting each card in `edited`.

## Workflow follow-up

- Archive with `/opsx:archive` in the same commit as the implementation.
