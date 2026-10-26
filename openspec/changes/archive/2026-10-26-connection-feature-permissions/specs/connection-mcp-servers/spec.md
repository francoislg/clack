# Spec Delta

## MODIFIED Requirements

### Requirement: Availability limited to the requester's addressed turns
A connection-bound server SHALL be listed in the integrations catalog and attachable only in an addressed turn whose requester's grant makes its feature usable and whose feature's permissions all allow the turn. In any other turn it SHALL be neither listed nor attachable, and `attach_integration` on it SHALL return an error naming why.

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
- **WHEN** a scheduled job created by the granted user fires
- **THEN** `acme` is not listed and not attached

#### Scenario: Feature denied by a permission
- **WHEN** the granted user mentions Clack in a channel and `acme-plugin:workspace`'s Where value is `dm`
- **THEN** `acme` is not listed, not re-attached for the turn even if the user attached it earlier in the thread, and the feature's stub says it only works in a DM with Clack
