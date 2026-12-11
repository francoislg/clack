# google-drive-search Specification

## Purpose
The google plugin's `search_drive` tool: searching the requester's Google Drive across file types with Drive's own filters and sort orders, and the shape of each result, shortcuts included.

## Requirements

### Requirement: Drive search tool
The Docs feature SHALL register `search_drive`, requiring the `google/docs` connection and calling Drive `files.list` only through `sdk.connections.fetch`, over My Drive and shared drives, always excluding trashed files. It SHALL return up to `limit` results (1–20, default 10), a note when nothing matched, and a note when more results exist. Results SHALL NOT be shared in a thread.

#### Scenario: Text search across types
- **WHEN** a connected user asks for files about onboarding with no type
- **THEN** `search_drive` returns matching files of every type, excluding trashed ones

#### Scenario: More matches than the limit
- **WHEN** Drive reports more matching files than `limit`
- **THEN** the result notes that more files match and the search can be narrowed

#### Scenario: Escaped values
- **WHEN** the query, an owner email or a folder id contains a single quote or a backslash
- **THEN** each is escaped inside the Drive query and the not-trashed filter still applies

### Requirement: Text and type filters
`search_drive` SHALL accept an optional `query`, matched against full text, or against titles by prefix when `titleOnly` is true, and an optional `type`: one or more of doc, sheet, slides, form, pdf, folder, image. Without `type` it SHALL search every file type.

#### Scenario: Title search
- **WHEN** `search_drive` is called with `query: "Q3 plan"` and `titleOnly: true`
- **THEN** only files whose title starts with that text are returned

#### Scenario: Several types
- **WHEN** `type` is `["sheet", "pdf"]`
- **THEN** only spreadsheets and PDFs are returned

### Requirement: Date, owner and location filters
`search_drive` SHALL accept, each added to the Drive query only when given: `modifiedAfter`, `modifiedBefore`, `createdAfter`, `createdBefore`, `viewedAfter` (an RFC 3339 instant or a `YYYY-MM-DD` date, read as midnight UTC); `owner` ("me" or an email); `sharedWithMe`; `starred`; and `folderId` (direct children of that folder).

#### Scenario: Filter-only search
- **WHEN** `search_drive` is called with `type: ["sheet"]` and `modifiedAfter` and no query
- **THEN** it returns the spreadsheets modified after that date

#### Scenario: Invalid filter value
- **WHEN** a date is not RFC 3339 or `YYYY-MM-DD`, an owner is neither "me" nor an email, a folder id has characters outside letters, digits, `-` and `_`, or `titleOnly` is set without a query
- **THEN** the tool refuses without calling Google and names the argument

#### Scenario: Owner me
- **WHEN** `owner` is "me"
- **THEN** only files the requester owns are returned

### Requirement: Sort order
`search_drive` SHALL accept `orderBy`: relevance, modified, viewed, created or name (the dates newest first). A search with a `query` SHALL keep Drive's relevance order: an `orderBy` other than relevance is not sent, and the result notes it. A search without a query SHALL default to modified.

#### Scenario: Latest files
- **WHEN** `search_drive` is called with no query and `orderBy: "viewed"`
- **THEN** the files are returned most recently viewed by the requester first

#### Scenario: Sort with text
- **WHEN** `search_drive` is called with a query and `orderBy: "modified"`
- **THEN** the results are in relevance order and the result notes that sorting applies only without a query

### Requirement: Result shape
Each result SHALL carry `id`, `name`, `type` (doc, sheet, slides, form, pdf, folder, image or other), `mimeType`, `modifiedTime`, `owner`, `link` and `readable` (true for a Google Doc, Google Slides, a PDF, an image or a text file, the types `read_drive_file` opens).

#### Scenario: Mixed results
- **WHEN** a search returns a Doc, a spreadsheet and a PDF
- **THEN** the Doc and the PDF are `readable: true`, the spreadsheet is `readable: false`, and each carries its type and link

### Requirement: Shortcuts in results
A Drive shortcut SHALL be reported with its target's id, type, MIME type and readability, its own name and link, and `shortcut: true`, without `modifiedTime` or `owner` (Drive reports those for the shortcut, not its target). A `type` filter SHALL NOT match shortcuts, and date filters and sort SHALL apply to a shortcut's own dates; the tool description SHALL say both.

#### Scenario: Shortcut to a Doc
- **WHEN** a result is a shortcut to a Google Doc
- **THEN** it carries the Doc's id, type doc, `readable: true` and `shortcut: true`
