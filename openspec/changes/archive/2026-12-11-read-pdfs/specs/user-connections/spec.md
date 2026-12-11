# Spec Delta

## ADDED Requirements

### Requirement: Disconnect removes private downloads
Disconnecting a provider, and a roster purge, SHALL delete every private downloads folder of the user (`data/downloads/private+<userId>+<sessionId>/`, every session) with its files and their ledger entries.

#### Scenario: User disconnects after reading Drive PDFs
- **WHEN** a user who opened Drive PDFs in two threads disconnects Google
- **THEN** neither of their two private downloads folders exists any more

#### Scenario: Other users untouched
- **WHEN** Alice disconnects
- **THEN** Bob's private downloads and every shared session folder are unchanged
