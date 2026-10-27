# Spec Delta

## MODIFIED Requirements

### Requirement: Gmail feature
When `features.gmail` is on, the plugin SHALL register feature `gmail` (label "Gmail (read)", scope `https://www.googleapis.com/auth/gmail.readonly`) and, on the on-demand group `google:gmail`, the tools `search_gmail`, `get_email`, `get_email_thread` and `list_gmail_labels`, each requiring that feature. The tools SHALL call Google only through `sdk.connections.fetch` and SHALL only read: no tool sends, drafts, labels, moves or deletes mail.

#### Scenario: Feature registered
- **WHEN** the plugin starts with `features.gmail` true
- **THEN** the `gmail` feature and its four tools are registered, the tools through the `google:gmail` group handle as `mcp__google_gmail__*`, and a connected user's consent asks for `gmail.readonly` only
- **AND** a connected requester's addressed turn gets the tools after `attach_integration("google:gmail")`

#### Scenario: Not connected
- **WHEN** an addressed turn's requester has not granted `gmail`
- **THEN** the turn gets the `connect_google_gmail` stub instead of the Gmail tools
