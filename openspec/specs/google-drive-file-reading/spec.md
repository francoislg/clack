# google-drive-file-reading Specification

## Purpose
How the google plugin's `read_drive_file` tool reads any Drive file the requester can access: resolving the file, choosing a reading by its type, and handing non-Doc content to core file opening.

## Requirements

### Requirement: File resolution
`read_drive_file` SHALL accept a Docs, Slides or Drive file link, or a bare file id, and read the file's name, MIME type, size, version marker and shortcut target through one Drive metadata call made through `sdk.connections.fetch`, on every call. A shortcut SHALL be read as its target, by the target's type.

#### Scenario: Drive file link
- **WHEN** `read_drive_file` is given `https://drive.google.com/file/d/<id>/view`
- **THEN** the file with that id is read

#### Scenario: Shortcut to a PDF
- **WHEN** `read_drive_file` is given the id of a shortcut whose target is a PDF
- **THEN** the target PDF is read as a PDF, and the shared resource recorded is the shortcut's id

#### Scenario: No access
- **WHEN** the metadata call answers 403 or 404
- **THEN** the tool returns "not found or you don't have access" and downloads nothing

#### Scenario: Not a link or id
- **WHEN** the argument is neither a supported link nor an id
- **THEN** the tool refuses and names the accepted forms

### Requirement: Reading by type
`read_drive_file` SHALL read a Google Doc as Markdown, export Google Slides as PDF, and download a PDF, an image or a text file. Any other type SHALL return its name, type and link with a note that it cannot be read, without downloading it. The `tab`, `section` and `offset` arguments SHALL apply to Google Docs only.

#### Scenario: PDF in Drive
- **WHEN** the file is a PDF
- **THEN** its bytes are downloaded and opened through core file opening, and the result is core's PDF result

#### Scenario: Slides deck
- **WHEN** the file is a Google Slides deck
- **THEN** it is exported as PDF and opened through core file opening

#### Scenario: Spreadsheet
- **WHEN** the file is a Google Sheet or an Office file
- **THEN** the tool returns its name, type and link and says this type cannot be read

#### Scenario: Part arguments on a PDF
- **WHEN** `section` is given for a PDF
- **THEN** the tool refuses and says `tab`, `section` and `offset` apply to Google Docs only

### Requirement: Download size limit
A file larger than 25 MB, by its metadata size or its downloaded body, SHALL NOT be opened; the tool SHALL return its name, type, size and link and say it is too large. An export Google refuses for size SHALL be reported the same way.

#### Scenario: 40 MB PDF
- **WHEN** the metadata reports a 40 MB PDF
- **THEN** nothing is downloaded and the tool says the file is too large, with its link

#### Scenario: Body over the limit
- **WHEN** the metadata reports no size, or one under 25 MB, and the downloaded body exceeds 25 MB
- **THEN** the download stops and the tool says the file is too large, with its link

#### Scenario: Oversized Slides export
- **WHEN** Google refuses to export a Slides deck as PDF because it is too large
- **THEN** the tool says the file is too large, with its name, type and link

### Requirement: Shared in the thread
`read_drive_file` SHALL be shareable in a thread with the file id it was given as the resource, for every type it reads.

#### Scenario: Shared PDF re-read
- **WHEN** Alice read a Drive PDF in a thread and Bob, who has no Google connection, asks about it
- **THEN** Bob's turn re-reads that PDF through Alice's grant, and any other file id is refused
