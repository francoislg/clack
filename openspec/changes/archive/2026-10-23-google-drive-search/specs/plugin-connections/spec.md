## MODIFIED Requirements

### Requirement: Shareable connection tools
A plugin SHALL be able to declare a connection-gated tool shareable in a thread, naming the argument that identifies the resource and a parser to a resource id. When such a tool, registered in full, returns a non-error result with the requester's own grant, core SHALL record a connection resource grant (feature, resource id, requester as grantor) on the turn's session. Plugins SHALL have no SDK member that reads or writes a session's grants.

#### Scenario: Doc read in a channel thread
- **WHEN** a granted user's turn reads a Doc with `read_doc` in a channel thread
- **THEN** a grant for that Doc is recorded on the thread's session with that user as grantor

#### Scenario: Failed read
- **WHEN** a shareable tool returns an error result
- **THEN** nothing is recorded

#### Scenario: Non-shareable tool
- **WHEN** a granted user's turn runs `search_drive`
- **THEN** nothing is recorded

#### Scenario: Read through another grantor
- **WHEN** a call reads a resource with another user's grant
- **THEN** no grant is recorded for the caller

### Requirement: Shared resource reads
A call of a shareable tool whose parsed resource id has a grant on the session with a usable grantor SHALL run with that grantor's grant, in full or shared mode. For a turn with a requester whose own grant does not register the tool in full, core SHALL register it in shared mode when the session holds such grants for its feature: its description lists those resources, and a call for any other resource SHALL be refused before the plugin's handler runs.

#### Scenario: Another user re-reads a shared Doc
- **WHEN** a user without a Google grant asks in a thread where another user read a Doc
- **THEN** `read_doc` is available for that Doc only and reads it with the grantor's grant

#### Scenario: Another Doc requested
- **WHEN** that user asks `read_doc` for a Doc with no grant in the thread
- **THEN** the call is refused without reaching the plugin

#### Scenario: Search stays private
- **WHEN** a turn in that thread has no usable grant of its own
- **THEN** `search_drive` is not registered in any mode

#### Scenario: Granted user reads a shared Doc
- **WHEN** a user with their own grant calls their full `read_doc` for a Doc another user's grant covers in the thread
- **THEN** the call runs with the grantor's grant

#### Scenario: Grantor disconnects
- **WHEN** the grantor disconnects or their grant expires or loses the feature
- **THEN** their resources are not readable through them, and no later turn gets the tool in shared mode for them

#### Scenario: Re-shared after the grantor left
- **WHEN** a granted user reads a Doc whose recorded grantor's grant is no longer usable
- **THEN** the read runs with the user's own grant and the Doc's grant names them as grantor

#### Scenario: Unaddressed turn in the thread
- **WHEN** an auto-respond turn runs in a thread holding a usable Doc grant
- **THEN** `read_doc` is available in shared mode for that Doc
