# Spec Delta

## MODIFIED Requirements

### Requirement: Image Disk Cache

The system SHALL keep a downloaded Slack image in the session's downloads folder through core file opening, so follow-up queries and retries in the same session reuse it without another Slack API call. Another session SHALL download it again.

#### Scenario: Cache miss downloads and stores

- **WHEN** the `view_slack_file` tool is called for an image with no copy in the session's downloads folder
- **THEN** the system downloads the image from Slack, saves it in `data/downloads/<sessionId>/` and records its Slack file id on the file ledger entry

#### Scenario: Cache hit returns stored image

- **WHEN** the `view_slack_file` tool is called again in the same session for an image already saved there
- **THEN** the system reads the saved image from disk without making a Slack API call
- **AND** returns the same base64-encoded image content

#### Scenario: Cache persists across sessions

- **WHEN** a different session references the same Slack file ID
- **THEN** that session checks access and downloads the image into its own downloads folder; no copy is shared between sessions
