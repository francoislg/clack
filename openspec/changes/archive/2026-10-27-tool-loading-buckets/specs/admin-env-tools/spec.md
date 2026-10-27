# Spec Delta

## MODIFIED Requirements

### Requirement: Tool Role Gating

The system SHALL gate env tools to users with the admin or owner role. The tools SHALL be registered on the core group `clack:admin` and be in a turn's tool list once that group is loaded.

#### Scenario: Admin can use env tools
- **WHEN** the tool server is built for a user with admin or owner role
- **THEN** `admin_set_env` and `admin_list_env` are registered on `clack:admin`
- **AND** they are in the turn's tool list once `clack:admin` is loaded: attached through `attach_integration("clack:admin")`, pre-attached, or resumed

#### Scenario: Non-admin cannot use env tools
- **WHEN** the tool server is built for a user with member or dev role
- **THEN** `admin_set_env` and `admin_list_env` are NOT registered

#### Scenario: Tools absent until the group loads
- **WHEN** an admin's turn has not loaded `clack:admin`
- **THEN** `admin_set_env` and `admin_list_env` are not in the turn's tool list
- **AND** after `attach_integration("clack:admin")` they are
