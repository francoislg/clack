## MODIFIED Requirements

### Requirement: Google Docs feature
When `features.docs` is on, the plugin SHALL register feature `docs` (label "Google Docs (read)" from its dictionary, scope `https://www.googleapis.com/auth/drive.readonly`) and the tools `search_drive` and `read_doc`, both requiring the `google/docs` connection, plus a `google_doc` reference kind matching `docs.google.com/document/d/<id>` links with reader `read_doc` and must-open set. The tools SHALL call Google only through `sdk.connections.fetch`.

#### Scenario: Search
- **WHEN** a connected user asks in a DM for a doc about onboarding
- **THEN** `search_drive` returns up to `limit` (1–20, default 10) files the user can access, with id, name, type, modified time, owner, link and whether `read_doc` can read it, excluding trashed files

#### Scenario: Query with quotes
- **WHEN** the search query contains a single quote or a backslash
- **THEN** the character is escaped inside the Drive query, and the not-trashed filter still applies

#### Scenario: No match
- **WHEN** no file matches the search
- **THEN** `search_drive` returns an empty list with a note saying nothing matched

#### Scenario: More matches than the limit
- **WHEN** Drive reports more matching files than `limit`
- **THEN** the result notes that more files match and the search can be narrowed

#### Scenario: Long document
- **WHEN** a Doc's Markdown is longer than one `read_doc` page
- **THEN** `read_doc` returns an outline and the first page instead of truncating, and every part stays reachable

#### Scenario: Read by link
- **WHEN** a connected user pastes a Docs link in a DM
- **THEN** the link is listed as a `google_doc` reference and `read_doc` returns the document, or its outline and first page, as Markdown

#### Scenario: Unrecognized doc argument
- **WHEN** `read_doc` is given text that is neither a Docs link nor a file id
- **THEN** the tool refuses without calling Google and says to give a Docs link or a file id

#### Scenario: No access
- **WHEN** Drive answers 403 or 404 for the requested doc
- **THEN** the tool returns "not found or you don't have access"

#### Scenario: Not a Google Doc
- **WHEN** `read_doc` is given the id of a file that is not a Google Doc, or a shortcut to such a file
- **THEN** the tool returns that only Google Docs are supported, naming the file's type

#### Scenario: Upstream failure
- **WHEN** Drive or the Docs API answers with another non-2xx status, or core refuses the request
- **THEN** the tool returns an error naming the HTTP status or core's reason, without the response body

#### Scenario: Part of a shared Doc
- **WHEN** a Doc read in a thread is shared and a later turn without the feature reads one of its tabs
- **THEN** the tab is read through the grantor's connection, since the shared resource is the Doc id whatever part is selected
