# Proposal

## Why

People ask Clack about their email: "did the vendor reply about the invoice?", "what did Sam send me about the launch?", "summarize that thread". The google plugin already holds each user's Google connection and reads Drive and Calendar through it; Gmail fits as one more read-only feature, with tools shaped like the Drive and Calendar ones.

## What Changes

- A new connection feature `gmail` "Gmail (read)" on the Google provider, with the single scope `gmail.readonly`. Nothing sends, drafts, labels, archives or deletes mail.
- Four tools, all requiring `gmail`:
  - `search_gmail`, shaped like `search_drive` and `search_calendar`: structured filters (from, to, subject, after, before, label, unread, has attachment, in inbox, include spam and trash) plus a free-text `query` in Gmail's search syntax, newest first, with notes;
  - `get_email`: one message with its headers, body as text and attachment metadata, paged when long;
  - `get_email_thread`: a whole conversation in order, quoted replies trimmed, paged when long;
  - `list_gmail_labels`: the requester's labels (the counterpart of `list_calendars`).
- Email bodies are marked in every result as the sender's text to be treated as data, never as instructions, and the tool descriptions say so.
- Gmail data is never shared in a thread: every call uses the requester's own connection, on addressed turns only, like Calendar.
- The provider's `apiHosts` gains `gmail.googleapis.com`.
- Config gains `features.gmail` (default `false`).
- **BREAKING** (operators): enabling Gmail needs the Gmail API enabled in the Cloud project and `gmail.readonly` added to the OAuth consent screen. `gmail.readonly` is a Google restricted scope: fine for an Internal (Workspace-only) app, while an External app would need Google's security assessment.

## Capabilities

### New Capabilities
- `google-gmail`: the read-only Gmail feature, its search, message, thread and label tools, how bodies are rendered and paged, and how email content is presented as untrusted.

### Modified Capabilities
- `google-plugin`: the config's `features` adds `gmail`, and the provider's `apiHosts` adds `gmail.googleapis.com`.

## Impact

- Code:
  - New `src/plugins/google/gmail/` (API calls, query builder, MIME body extraction, HTML-to-text, views, tools).
  - `pageOf` / `Page` / `PAGE_CHARS` move from `docs/docParts.ts` to a shared `src/plugins/google/paging.ts`, used by Docs and Gmail.
  - Changed: `index.ts` (feature registration), `config.ts`, `provider.ts` (feature builder, `apiHosts`), `constants.ts`, `i18n.ts` (feature label, tool labels).
- APIs: Gmail API v1 on `gmail.googleapis.com`.
- Docs: `docs/google-plugin.md` (Gmail API, scope, restricted-scope note, tools), `CLAUDE.md` (Google plugin bullet).
- No core change, no new dependency.
