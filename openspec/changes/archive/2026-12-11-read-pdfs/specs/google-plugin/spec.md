# Spec Delta

## MODIFIED Requirements

### Requirement: Google Docs feature
When `features.docs` is on, the plugin SHALL register feature `docs` (label "Google Drive (read)", scope `drive.readonly`) and the tools `search_drive` and `read_drive_file`, both requiring the `google/docs` connection, plus must-open reference kinds read by `read_drive_file`: `google_doc` for `docs.google.com/document/d/<id>` links and `google_drive_file` for `drive.google.com/file/d/<id>` and `docs.google.com/presentation/d/<id>` links. The tools SHALL call Google only through `sdk.connections.fetch`.

#### Scenario: Search
- **WHEN** a connected user asks in a DM for a doc about onboarding
- **THEN** `search_drive` returns up to `limit` (1–20, default 10) files the user can access, with id, name, type, modified time, owner, link and whether `read_drive_file` can read it, excluding trashed files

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
- **WHEN** a Doc's Markdown is longer than one `read_drive_file` page
- **THEN** `read_drive_file` returns an outline and the first page instead of truncating, and every part stays reachable

#### Scenario: Read by link
- **WHEN** a connected user pastes a Docs link in a DM
- **THEN** the link is listed as a `google_doc` reference and `read_drive_file` returns the document, or its outline and first page, as Markdown

#### Scenario: Drive file link
- **WHEN** a connected user pastes a `drive.google.com/file/d/<id>` link to a PDF in a DM
- **THEN** the link is listed as a `google_drive_file` reference that must be opened, and `read_drive_file` opens the PDF

#### Scenario: Unrecognized doc argument
- **WHEN** `read_drive_file` is given text that is neither a supported link nor a file id
- **THEN** the tool refuses without calling Google and says to give a Docs, Slides or Drive file link, or a file id

#### Scenario: No access
- **WHEN** Drive answers 403 or 404 for the requested file
- **THEN** the tool returns "not found or you don't have access"

#### Scenario: Not a Google Doc
- **WHEN** `read_drive_file` is given the id of a Google Sheet, or a shortcut to one
- **THEN** the tool returns that this type cannot be read, naming the file's type and link

#### Scenario: Upstream failure
- **WHEN** Drive or the Docs API answers with another non-2xx status, or core refuses the request
- **THEN** the tool returns an error naming the HTTP status or core's reason, without the response body

#### Scenario: Part of a shared Doc
- **WHEN** a Doc read in a thread is shared and a later turn without the feature reads one of its tabs
- **THEN** the tab is read through the grantor's connection, since the shared resource is the Doc id whatever part is selected
