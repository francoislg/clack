## ADDED Requirements

### Requirement: Server-side checks on config-file edit actions
The `edit_config_file` and `chat_edit_config_file` Home Tab actions SHALL verify that the acting user (`body.user.id`) can edit configuration before reading any file. They SHALL accept only a directory that is a known role or configured repository name and a filename matching the instruction-file pattern. The underlying file reader SHALL refuse any resolved path outside the configuration directories.

#### Scenario: Member forges an edit action
- **WHEN** a non-admin user sends an `edit_config_file` action
- **THEN** no file is read and no modal or DM is sent

#### Scenario: Member forges a chat-edit action
- **WHEN** a non-admin user sends a `chat_edit_config_file` action
- **THEN** no file is read and nothing is uploaded

#### Scenario: Traversal in the filename
- **WHEN** an admin's action carries a known directory with the filename `../../mcp.json`
- **THEN** the action is refused and no file outside the configuration directories is read

#### Scenario: Traversal value
- **WHEN** an admin's action carries the value `../mcp.json`
- **THEN** the action is refused and `data/mcp.json` is not read
