# Spec Delta

## MODIFIED Requirements

### Requirement: Tool Role Gating

The system SHALL gate all admin config tools to users with the admin or owner role. The tools SHALL be registered on the core group `clack:admin` and be in a turn's tool list once that group is loaded.

#### Scenario: Admin can use admin tools
- **WHEN** the tool server is built for a user with admin or owner role
- **THEN** `admin_read_file`, `admin_write_file`, and `admin_restart_app` are registered on `clack:admin`
- **AND** they are in the turn's tool list once `clack:admin` is loaded: attached through `attach_integration("clack:admin")`, pre-attached, or resumed

#### Scenario: Non-admin cannot use admin tools
- **WHEN** the tool server is built for a user with member or dev role
- **THEN** `admin_read_file`, `admin_write_file`, and `admin_restart_app` are NOT registered

#### Scenario: Tools absent until the group loads
- **WHEN** an admin's turn has not loaded `clack:admin`
- **THEN** `admin_read_file`, `admin_write_file`, and `admin_restart_app` are not in the turn's tool list
- **AND** after `attach_integration("clack:admin")` they are
