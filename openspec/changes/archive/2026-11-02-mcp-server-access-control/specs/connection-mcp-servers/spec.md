## MODIFIED Requirements

### Requirement: Per-requester attachment

A successful attach SHALL be recorded on the private conversation entry, for the thread, of the user whose token it carries (the requester, or the creator in a scheduled run), never on the session's attached integrations. At the start of each later addressed turn of that user with a usable grant, the server SHALL be re-attached with a fresh token, unless it is hidden from the turn (see `mcp-access-control`). It SHALL NOT be attached in any other turn.

#### Scenario: Requester's next turn
- **WHEN** the granted user replies to Clack in the thread after attaching `acme`
- **THEN** `acme` is attached for that turn with a fresh token, without a new `attach_integration` call

#### Scenario: Session attachments stay clean
- **WHEN** the granted user attaches `acme`
- **THEN** the session's attached integrations do not list `acme`

#### Scenario: Grant expired since the attach
- **WHEN** the granted user's grant expired after they attached `acme` and they mention Clack again
- **THEN** `acme` is not attached and the connect stub is registered

#### Scenario: Second granted user in the same thread
- **WHEN** user A attached `acme`, and user B, with their own usable grant for the feature, mentions Clack in the same thread
- **THEN** B's turn does not attach `acme` until B attaches it, and B's attach carries B's own token, never A's

#### Scenario: Creator follows up on a scheduled run
- **WHEN** a scheduled run of user A's job attached `acme` and A then replies to Clack in the job's thread, where the feature is usable for that turn
- **THEN** `acme` is attached for A's turn with A's fresh token

#### Scenario: Another user follows up on a scheduled run
- **WHEN** a scheduled run of user A's job attached `acme` and user B replies in the job's thread
- **THEN** `acme` is not attached for B's turn

#### Scenario: Requester's role dropped below minRole since the attach
- **GIVEN** `acme` has `minRole: "admin"` and a user attached it while an admin
- **WHEN** that user, now a `member` with a usable grant, mentions Clack in the thread
- **THEN** `acme` is not attached and no token is requested
- **AND** their private conversation entry still records `acme`
