## 1. Shared paging

- [x] 1.1 Move `pageOf`, `Page` and `PAGE_CHARS` from `src/plugins/google/docs/docParts.ts` to a new `src/plugins/google/paging.ts`, with their tests moved from `docParts.test.ts` to `paging.test.ts`. Update every import (`readDoc.ts`, the Docs tests), with no re-export. Verify with `npm run test:related -- src/plugins/google/paging.ts src/plugins/google/docs/docParts.ts`.

## 2. Config and registration

- [x] 2.1 `src/plugins/google/config.ts`: `features` gains `gmail` (zod default `false`). Update `DEFAULT_CONFIG`, `sameConfig` and the config tests, including a config without `gmail` loading with Gmail off and the other flags unchanged.
- [x] 2.2 `constants.ts`: add `GMAIL_FEATURE_KEY`, `GMAIL_READONLY_SCOPE` and `GMAIL_API_URL`. `provider.ts`: add `buildGmailFeature(label)` and `gmail.googleapis.com` to `apiHosts`. Tests in `provider.test.ts` cover the feature's scope and the three hosts.
- [x] 2.3 `i18n.ts`: add `feature.gmail`, `what.gmail_feature` and the four tool labels in EN and FR. `index.ts`: add `registerGmail` (feature, then the four tools requiring `google/gmail`, none with `shareInThread`). Extend `plugin.test.ts` with Gmail alone, Gmail off, and no Gmail tool declaring share-in-thread.

## 3. Gmail API layer

- [x] 3.1 Create `gmail/gmailSchema.ts` (permissive zod schemas for the message list, message metadata/full, MIME part, thread, labels and attachment data) with `gmailSchema.test.ts` covering a nested multipart payload and missing optional fields.
- [x] 3.2 Create `gmail/gmailApi.ts` (design Decisions 2 and 9) with `gmailApi.test.ts`, passing `{ connections: { fetch: vi.fn<ClackSdk["connections"]["fetch"]>() } }`. Cover each URL and its query params (`format`, `metadataHeaders`, repeated `labelIds`, `includeSpamTrash`), the 404 → no-access message, the disabled-API message, and a core refusal.
- [x] 3.3 Create `gmail/gmailQuery.ts` (design Decision 3, `buildGmailSearch` and `resolveLabel`) with `gmailQuery.test.ts` covering:
  - each filter alone, and `query` combined with filters;
  - quotes in `from` / `subject` values;
  - `after` / `before` as epoch seconds, `YYYY-MM-DD` read as midnight UTC, an invalid date naming its argument, and `before` ≤ `after`;
  - `unread: false`;
  - a label resolved by name case-insensitively and by id, an unknown label refused, and `inInbox` combined with `label`;
  - `includeSpamTrash` sent only when asked.

## 4. Bodies

- [x] 4.1 Create `gmail/htmlText.ts` (design Decision 5) with `htmlText.test.ts` covering:
  - paragraphs and line breaks, list items, links with differing text;
  - script/style/head and comments dropped;
  - named and numeric entities;
  - `dropQuotes` removing `blockquote` and `.gmail_quote`;
  - blank-line collapsing.
- [x] 4.2 Create `gmail/mimeBody.ts` (design Decision 4) with `mimeBody.test.ts` covering:
  - a single-part message;
  - `multipart/alternative` preferring text, and HTML-only;
  - a nested `multipart/mixed` with attachments listed and never used as the body;
  - a `charset=iso-8859-1` part, and an unknown charset falling back to UTF-8;
  - an out-of-line body part, through a mocked fetcher argument;
  - no text part noted.
- [x] 4.3 Create `gmail/quoteTrim.ts` (design Decision 6) with `quoteTrim.test.ts` covering:
  - an English and a French attribution line;
  - `>` lines without an attribution;
  - text after the quoted block kept;
  - a body with no quote unchanged.
- [x] 4.4 Create `gmail/emailView.ts` (headers, label names from the label list, `internalDate` as ISO, unread flag, the `untrustedContent` text) with `emailView.test.ts`.

## 5. Tools

- [x] 5.1 Create the four tools in `gmail/tools/` (`searchGmail.ts`, `getEmail.ts`, `getEmailThread.ts`, `listGmailLabels.ts`) per design Decisions 2, 7, 8 and 9. Each gets a unit test file that mocks `gmailApi` (and `gmailQuery` / `mimeBody` / `quoteTrim` / `paging` where used) at the module boundary. Cover:
  - a validation refusal making no call;
  - an id failing the Gmail id pattern refused before any call (`get_email`, `get_email_thread`);
  - the more-matches and no-match notes, and a failed metadata fetch reported as a note;
  - a failed `labels.list`: refusal when `label` is given, raw label ids plus a note otherwise;
  - `untrustedContent` on every content result;
  - paging with `offset` / `nextOffset` and an offset past the end;
  - thread messages oldest first;
  - descriptions mentioning untrusted content and sharing only what answers outside a DM.
- [x] 5.2 Create `gmail/gmail.integration.test.ts`. With only `connections.fetch` faked by URL, it:
  - searches with filters, through labels, list and metadata;
  - reads an HTML-only message;
  - reads a three-message thread with quoted replies trimmed;
  - pages a long body;
  - gets the disabled-API refusal.
- [x] 5.3 Run `src/tools/servedToolSchemas.integration.test.ts` and `src/plugins-core/pluginBoundary.guard.test.ts`, and fix anything they report.

## 6. Docs

- [x] 6.1 `docs/google-plugin.md`:
  - setup: enable the Gmail API and add `gmail.readonly` to the consent screen, noting it is a restricted scope (no verification for an Internal app; an External app needs Google's security assessment);
  - config: `features.gmail`;
  - usage: the four tools, read-only, nothing shared in a thread;
  - the prompt-injection note;
  - troubleshooting: Gmail API not enabled.
- [x] 6.2 `CLAUDE.md` Google plugin bullet: add the `gmail` feature (`gmail.readonly`) with its tools and `gmail.googleapis.com` in `apiHosts`, and note that email text is marked untrusted. Verify by reading the bullet against design Decisions 8 and 10.

## 7. Verify

- [x] 7.1 `npm run check` passes.
- [x] 7.2 `openspec validate google-gmail --strict` passes.
