## MODIFIED Requirements

### Requirement: Availability limited to the requester's addressed turns
A connection-bound server SHALL be listed in the integrations catalog and attachable only in an addressed turn whose requester's grant makes its feature usable and whose feature's permissions all allow the turn, or in a scheduled run that may use its feature with the job creator's grant. In any other turn it SHALL be neither listed nor attachable, and `attach_integration` on it SHALL return an error naming why.

#### Scenario: Granted requester asks Clack
- **WHEN** a user whose grant makes `acme-plugin:workspace` usable mentions Clack
- **THEN** the catalog lists `acme` and `attach_integration("acme")` attaches it

#### Scenario: Another user in the same thread
- **WHEN** a user without that grant mentions Clack in the thread where the granted user attached `acme`
- **THEN** `acme` is not listed, not attached, and `attach_integration("acme")` is refused

#### Scenario: Unaddressed turn of the granted user
- **WHEN** an auto-respond rule answers a message of the granted user that did not address Clack
- **THEN** `acme` is not listed and not attached

#### Scenario: Addressed turn without a usable grant
- **WHEN** a user whose grant for the feature is expired mentions Clack
- **THEN** `acme` is not listed and the feature's connect stub is registered

#### Scenario: Scheduled run
- **WHEN** a scheduled job created by the granted user fires and the feature's Where value does not include Scheduled jobs
- **THEN** `acme` is not listed and not attached

#### Scenario: Scheduled run with the Scheduled jobs box
- **WHEN** a scheduled job created by the granted user fires, whoever started the run, and the feature's Where value includes Scheduled jobs
- **THEN** the catalog lists `acme` and `attach_integration("acme")` attaches it with the creator's access token

#### Scenario: Feature denied by a permission
- **WHEN** the granted user mentions Clack in a channel and `acme-plugin:workspace`'s Where value is DMs only
- **THEN** `acme` is not listed, not re-attached for the turn even if the user attached it earlier in the thread, and the feature's stub says it only works in a DM with Clack

### Requirement: Token injected at attach time only
Attaching a connection-bound server SHALL replace `${CLACK_CONNECTION_TOKEN}` with a fresh access token from the grant of the user the turn acts for (the requester, or the job creator in a scheduled run) and attach it through the session's dynamic server set. A connection-bound server SHALL never be part of the session-start server set, nor be always-on or pre-attached.

#### Scenario: Attach sends the requester's token
- **WHEN** `attach_integration("acme")` runs in the granted user's turn
- **THEN** the dynamic server set holds `acme` with `Authorization: Bearer <that user's access token>`

#### Scenario: Registry entry marked always-on
- **WHEN** the registry declares `acme` with `alwaysLoad: true`
- **THEN** `acme` is still absent from the session-start server set and a warning is logged

#### Scenario: Named as a pre-attached topic
- **WHEN** a scheduled job's `attachedTopics` names `acme`
- **THEN** `acme` is absent from the session-start server set and a warning is logged

#### Scenario: Token unavailable
- **WHEN** the access token cannot be obtained (refresh fails)
- **THEN** the attach fails with an error and no server is added

### Requirement: Per-requester attachment
A successful attach SHALL be recorded on the private conversation entry, for the thread, of the user whose token it carries (the requester, or the creator in a scheduled run), never on the session's attached integrations. At the start of each later addressed turn of that user with a usable grant, the server SHALL be re-attached with a fresh token. It SHALL NOT be attached in any other turn.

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
