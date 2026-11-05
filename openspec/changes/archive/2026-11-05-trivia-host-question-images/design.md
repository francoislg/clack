# Design

## Context

- The question-generation prompt builds each image question's Block Kit `image` block from `media.url`, the upstream URL an image-search plugin returned. Those URLs come from Wikimedia Commons, Cover Art Archive (a 307 to archive.org, then the file), TMDB and Brave.
- `post_questions` posts the blocks as given and stores them as `postedBlocks`. Every later repaint (roster, lock, reveal, invalidation) rebuilds from `postedBlocks`, so Slack fetches the upstream image again on each `chat.update`. Any slow or failed fetch gets the whole edit rejected with `invalid_blocks`.
- An earlier attempt to host images on Slack failed for three reasons: it read the file id from the wrong place (`files[0].id`, when it lives at `files[0].files[0].id`), it uploaded with `channel_id`, which posted the file as a stray message, and it put a private URL in `image_url`. `gemini-image` now uploads with no `channel_id` and references the file through `slack_file: { id }` (`src/plugins/gemini-image/generateImage.ts`), which renders in production.
- `editRevealIntoCard` and `editInvalidatedIntoCard` (`revealCards/editCard.ts`) catch every `chat.update` error and return normally. `refresh_question_cards` already wraps each card in a try/catch that writes to `errors`, but the editors never throw, and a card skipped for a missing `postedBlocks` or `messageLink` is also pushed to `edited`.

## Goals / Non-Goals

**Goals:**

- No post or repaint of a newly posted image question depends on the upstream image host.
- A rejected card edit shows up in `refresh_question_cards`'s result and in the log with Slack's detail messages.

**Non-Goals:**

- Re-hosting images on questions that are already posted. Their `postedBlocks` keep the upstream URL.
- Retrying a failed `chat.update`. The owner chose reporting only; the reveal prompt does not change.
- Changing the image-search plugins or their contract.
- Changing the live roster and lock editors' error handling (`freeform/roster.ts`). They benefit from hosting through `postedBlocks`.

## Decisions

### Decision 1: Host at post time, in `post_questions`

`post_questions` is the one place every question passes through on its way to Slack, prepped or not. Hosting there needs no new record field: the `slack_file` id lives in `postedBlocks`, which every repaint already reuses. Questions that were staged but never posted cost no upload.

Alternative considered: upload in `save_question` and stamp `media.slackFileId`. It leaves hours between upload and post, but it uploads images for staged questions that are never posted, adds a field and a second code path (staged questions saved before the change), and spreads the image logic across two tools.

### Decision 2: Host the whole batch before posting the first question

After the existing pre-flight checks and before the post loop, `post_questions` collects the distinct `image_url`s across the batch's unposted items and hosts each once, in parallel. Then it rewrites each item's blocks. Hosting first keeps the questions posting in quick succession, as they do today, and gives Slack a few seconds to process each file before it is referenced.

### Decision 3: A pure rewrite plus two deps

- New module `tools/questions/hostImages.ts`:
  - `collectImageUrls(blocks)`
  - `hostImages(urls, deps, questionIdFor)` → `Map<url, fileId>`, logging each fallback
  - `rewriteImageBlocks(blocks, hosted)`, which replaces `image_url` with `slack_file: { id }` and keeps `alt_text` (and `title` when present)
- Only top-level `image` blocks are rewritten. Claude authors image blocks at the top level, and the container is built from the stored card form at render time.
- `PostQuestionsSlackDeps` gains:
  - `uploadImage({ filename, data }) → Promise<string | null>` (the file id), using `filesUploadV2` with no `channel_id` and reading `files[0].files[0].id`. Slack takes the type from the filename's extension.
  - `fetchImage(url) → Promise<{ data: Buffer; mimeType: string }>`, using plugin `fetch` on `https:` URLs to public hosts only (no `localhost`, `.internal` or private, loopback or link-local IP literals), following at most 5 redirects itself and checking each hop the same way, with a 10 s abort timer (the pattern in `coverart-image-search/musicbrainz.ts`), and checks that the type is png, jpeg or gif and the size is 5 MB or less (`content-length` first, then a running count while the body streams in, stopping past the cap).
- Both live on the existing seam, so tests program them on the canonical fake.

The filename is `trivia-<questionId>.<ext>`, with `ext` taken from the MIME type.

Alternative considered: a `ClackSdk` member shared with `gemini-image`. The shared part is one `filesUploadV2` call plus the id path, and `gemini-image` uploads bytes it generated, not a fetched URL. Growing the SDK surface for that is not worth it now. If a third plugin needs it, move it into the SDK.

### Decision 4: Fallback keeps today's behavior

Any hosting failure (download error or timeout, unsupported type, oversize, upload error, missing id) leaves that URL out of the map, so its block keeps `image_url` and posts exactly as it does today. The warning names the question id and the reason. Hosting never fails an item or the batch.

### Decision 5: Card editors report, the tool records

- `editRevealIntoCard` and `editInvalidatedIntoCard` return `"edited" | "skipped"`. On a `chat.update` failure they rethrow an `Error` whose message names the question, Slack's error code and, when Slack sent them, `response_metadata.messages`.
- The detail is read from the Web API error's `data` through a small zod schema (`{ response_metadata?: { messages?: string[] } }`, permissive), not through casts.
- `refresh_question_cards` keeps its per-card try/catch, which already logs and pushes to `errors`, so each failure is logged once. It pushes to `skipped` when an editor returns `"skipped"`, or when `resolveLiveOrLockedCard` returns null.

## Risks / Trade-offs

- **[Risk] `chat.update` with a `slack_file` image is unverified here.** `gemini-image` only posts such blocks. Slack's image block allows `slack_file` on both posts and updates. → A live check after deploy: post an image round, answer it, reveal it and confirm each repaint. Errors now surface, so a failure would be visible.
- **[Risk] A file referenced right after upload may not be ready.** → The batch is hosted before any post. `gemini-image` references its uploads within seconds without trouble. If a post fails anyway, the item fails as today, and Claude's retry of `post_questions` is idempotent for already-posted items.
- **[Trade-off] Posting takes longer.** Each image adds a download and an upload (about 1–3 s, in parallel across the batch) before the first question posts.
- **[Trade-off] Hosted files accumulate.** Slack keeps the unshared bot files under the workspace's retention policy. Clack never deletes them, so a card's image keeps working for as long as the message exists.
- **[Trade-off] No retry.** A transient rejection of a card still built from an upstream URL (posted before this change, or after a fallback) is reported, not fixed. The owner or the next reveal re-runs `refresh_question_cards`.
