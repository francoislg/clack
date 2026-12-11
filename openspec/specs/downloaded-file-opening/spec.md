# downloaded-file-opening Specification

## Purpose
How core hands a file's downloaded bytes to Claude: by type, from a downloads folder whose scope matches the access that fetched the file, with long PDFs read in page ranges, for Slack files and for plugins alike.

## Requirements

### Requirement: Opening a file by type
Core file opening SHALL take a file's name, MIME type, source id and a loader for its bytes, and return a tool result by type: an image (PNG, JPEG, GIF, WebP) as an image block; a text type as UTF-8 text, invalid sequences replaced; a PDF as its saved path, size and page count with an instruction to open it with `Read`; any other type as name, type and size with a note that it cannot be read.

#### Scenario: PDF
- **WHEN** a 12-page PDF is opened
- **THEN** the result names its path, size and page count and tells Claude to call `Read` on the path

#### Scenario: Image
- **WHEN** a PNG is opened
- **THEN** the result is an image block with the PNG's bytes

#### Scenario: Text file
- **WHEN** a CSV file is opened
- **THEN** the result is its content as text

#### Scenario: Invalid UTF-8
- **WHEN** a file of a text type holds invalid UTF-8 byte sequences
- **THEN** the sequences are replaced and the text is returned, without an error

#### Scenario: Unsupported type
- **WHEN** a ZIP archive is opened
- **THEN** the result gives its name, type and size, says the format cannot be read, and neither loads nor saves anything

#### Scenario: Loader fails
- **WHEN** the loader reports an error
- **THEN** the result is an error naming it, and nothing is saved

### Requirement: Scoped downloads folder
Core SHALL save an opened file into the shared session folder `data/downloads/<sessionId>/` when it was fetched with access every turn of the session shares, and into the private folder `data/downloads/private+<userId>+<sessionId>/` when it was fetched with that user's own connection grant in that user's private conversation. No private folder SHALL lie inside a shared session folder.

#### Scenario: Requester's own Drive file
- **WHEN** Alice's addressed turn reads one of her Drive PDFs through her own grant
- **THEN** the file is saved in `data/downloads/private+<Alice's id>+<sessionId>/`, and nothing is added to the shared session folder

#### Scenario: Slack attachment
- **WHEN** a Slack PDF the requester may see is opened
- **THEN** the file is saved in the shared session folder

#### Scenario: Shared resource read by another person
- **WHEN** Bob's turn re-reads a Drive PDF Alice shared in the thread, through Alice's grant
- **THEN** the file is saved in the shared session folder

### Requirement: Private download names
A file saved in a private folder SHALL be named from its source id and an extension for its type, never from its title.

#### Scenario: Titled Drive file
- **WHEN** the Drive PDF "Salaries 2026.pdf" with id `1AbC` is saved privately
- **THEN** its file name is built from `1AbC`, and "Salaries" appears in no path

### Requirement: Reuse within a scope
Opening a file whose same version is already saved in the target folder SHALL reuse that copy without calling its loader. A version is the source id plus the source's version marker when it has one (Drive checksum or modified time; a Slack file id alone). A copy in another scope SHALL never be reused.

#### Scenario: Same reader reads twice
- **WHEN** Alice reads the same unchanged Drive PDF twice in one thread
- **THEN** the second read downloads nothing and returns the same path

#### Scenario: File changed
- **WHEN** the Drive PDF was edited between the two reads
- **THEN** the second read downloads it again

#### Scenario: Another reader
- **WHEN** Bob reads, through his own grant, a Drive PDF Alice already read in the same thread
- **THEN** it is downloaded again into Bob's private folder for that session

### Requirement: Whole reads of long PDFs are refused
A `Read` without `pages` of a PDF core opened whose page count is above 30 SHALL be denied with a message giving the page count and telling Claude to read ranges of at most 20 pages. A `Read` with `pages` SHALL be allowed. A PDF whose page count is unknown SHALL NOT be refused.

#### Scenario: 120-page PDF read whole
- **WHEN** a run calls `Read` on an opened 120-page PDF without `pages`
- **THEN** the call is denied and the reason names 120 pages and the range limit

#### Scenario: Page range
- **WHEN** the run calls `Read` on the same PDF with `pages` "1-20"
- **THEN** the call is allowed

#### Scenario: Short PDF
- **WHEN** a run calls `Read` on an opened 8-page PDF without `pages`
- **THEN** the call is allowed

#### Scenario: Exactly 30 pages
- **WHEN** a run calls `Read` on an opened 30-page PDF without `pages`
- **THEN** the call is allowed

### Requirement: Private downloads are hidden on task cards
A `Read` of a file in a private downloads folder SHALL show no task-card item and no file path.

#### Scenario: Private read in a channel
- **WHEN** Alice's turn in a channel thread reads a PDF in her private folder
- **THEN** the thread's task card shows no item naming the file

### Requirement: Plugin file opening
`sdk.files.open(ctx, { name, mimeType, sourceId, version?, load })` SHALL open a file through core file opening for a plugin tool call, choosing the folder from the call's turn context and grant. It SHALL refuse a call whose context is not live, or that belongs to no session.

#### Scenario: Plugin opens a PDF
- **WHEN** a connection tool calls `sdk.files.open` for a PDF during its call
- **THEN** the result is core's PDF result, with the file saved in the scope of the call's grant

#### Scenario: Stale context
- **WHEN** a plugin calls `sdk.files.open` after its tool call returned
- **THEN** the call is refused and nothing is saved
