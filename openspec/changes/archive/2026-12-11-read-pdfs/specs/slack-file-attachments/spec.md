# Spec Delta

## MODIFIED Requirements

### Requirement: File Viewing Tool

The system SHALL provide a `view_slack_file` MCP tool that opens any file reference: images, PDFs, text files, and the metadata of every other file. It SHALL resolve its argument through the Slack reference resolver and open the downloaded file through core file opening, in the session's shared downloads folder.

#### Scenario: View an image

- **WHEN** the `view_slack_file` tool is called with the id of an image
- **THEN** the system returns an `image` content block with the base64-encoded image and its mime type

#### Scenario: View a PDF file

- **WHEN** the `view_slack_file` tool is called with a file ID for a PDF
- **THEN** the system saves the PDF in the session's downloads folder and returns its path and page count, with an instruction to open it with the Read tool

#### Scenario: View a text-based file

- **WHEN** the `view_slack_file` tool is called with a file ID for a text-based file
- **THEN** the system reads the downloaded bytes as UTF-8 text
- **AND** returns a `text` content block with the file contents

#### Scenario: View an unsupported binary file

- **WHEN** the `view_slack_file` tool is called with a file ID for an unsupported binary format
- **THEN** the system returns a `text` content block describing the file (name, size, MIME type, and Slack's type label when present)
- **AND** the text explains that the file format cannot be read directly

#### Scenario: Handle invalid UTF-8 in text files

- **WHEN** a file classified as text-based contains invalid UTF-8 byte sequences
- **THEN** the system replaces invalid sequences rather than throwing an error

#### Scenario: Oversized file

- **WHEN** the `view_slack_file` tool is called for a file marked too large
- **THEN** the system returns the file's metadata and tells Claude to say the file is too large to open, without downloading it

#### Scenario: File not in the registry

- **WHEN** the `view_slack_file` tool is called with a file ID that is not in the run's registry
- **THEN** the system resolves it with the requester's access check and opens it when allowed, or returns the access-denied message when not

#### Scenario: A reference of another kind

- **WHEN** the `view_slack_file` tool is called with the id of a Slack List or canvas whose reader tool is registered
- **THEN** the system returns an error naming the kind and the tool to use instead

#### Scenario: Download failure

- **WHEN** `view_slack_file` downloads a file of any kind and the download fails
- **THEN** the tool returns an error result with a descriptive message

#### Scenario: Tool registered when files are available

- **WHEN** the query context has registered references OR a Slack client is available
- **THEN** the `view_slack_file` tool is registered in the Clack MCP server

#### Scenario: Cache hit

- **WHEN** the `view_slack_file` tool is called for a file already saved in the session's downloads folder
- **THEN** the system opens that copy without downloading the file again

#### Scenario: Cache miss

- **WHEN** the `view_slack_file` tool is called for a file that was opened only in another session
- **THEN** the system downloads the file from Slack into this session's downloads folder

## REMOVED Requirements

### Requirement: File Cache
**Reason**: A cache shared by every session let any query run open a Slack file by path without the requester's access check, and its files were never swept.
**Migration**: Slack files are saved per session in `data/downloads/<sessionId>/` (see `downloaded-file-opening`) and reused within the session. Files left in `data/cache/files/` are no longer read and can be deleted by the operator.
