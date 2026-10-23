# Proposal

## Why

`read_doc` exports a whole Google Doc as Markdown through Drive and cuts it at 100,000 characters: anything past the cut is unreachable, and Drive's export cannot select one tab, so Claude has no way to read the part of a long or multi-tab Doc that answers the question.

## What Changes

- `read_doc` reads the Doc through the Google Docs API (`documents.get` with every tab's content) and converts each tab to Markdown itself, instead of using Drive's Markdown export.
- A Doc whose content fits one page is returned whole; a Doc with more than one tab has each tab under its own heading.
- A larger Doc returns an outline first (tabs, nested tabs, and the headings in each, with their sizes) plus the first page of its first tab.
- New optional `read_doc` arguments select a part: `tab` (title or tab id; a Docs link's `?tab=` selects it by default), `section` (a heading, read with its subsections), and `offset` (the next page of a part longer than one page, given back as `nextOffset`).
- An unknown or ambiguous tab or section is refused with the available choices.
- The Google provider's `apiHosts` adds `docs.googleapis.com`. No new OAuth scope: `drive.readonly` covers `documents.get`, so connected users don't reconnect.
- A Docs API that isn't enabled for the operator's Google Cloud project gets its own error message, distinct from "no access".
- **BREAKING** (operators): the Google Docs API must be enabled in the Cloud project that owns the OAuth client; setup docs say so.
- Sharing in a thread is unchanged: the shared resource stays the Doc id, so any part of a shared Doc is readable through the grantor's connection.

## Capabilities

### New Capabilities
- `google-doc-reading`: how `read_doc` turns a Google Doc into readable parts — Docs-API retrieval, Markdown conversion per tab, the outline, part selection by tab and section, and paging.

### Modified Capabilities
- `google-plugin`: the provider's `apiHosts` adds `docs.googleapis.com`; the "Docs feature" requirement is replaced by "Google Docs feature": the same registration, with long Docs paged instead of truncated and Drive's export-size refusal gone.

## Impact

- Code: `src/plugins/google/docs/readDoc.ts` (rewritten around parts), new `src/plugins/google/docs/` modules for the Docs API fetch, the Docs-to-Markdown converter, and outline/selection/paging; `src/plugins/google/provider.ts` (`apiHosts`); the plugin's tool label strings if the label shows the selected part.
- APIs: Google Docs API v1 `documents.get?includeTabsContent=true`; Drive `files.get` stays for metadata (name, MIME-type check). Drive export is no longer called.
- Docs: `docs/google-plugin.md` (enable the Docs API, new arguments), `CLAUDE.md` Google plugin line.
- No change to core connections, sharing, the connection gate, or stored grants.
