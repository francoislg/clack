# Spec Delta

## MODIFIED Requirements

### Requirement: Auto-Respond Rule Tools Admin Gate

The system SHALL expose five MCP tools for managing auto-respond rules from chat, registered together behind a single admin permission gate on the core group `clack:auto-respond`, and in a turn's tool list once that group is loaded. Non-admin users MUST NOT see or be able to invoke these tools.

#### Scenario: Admin user sees rule tools

- **WHEN** the tool server builds the tool list for a user whose role satisfies `canEditConfig` (admin or owner)
- **AND** a Slack client is available in the tool context
- **AND** the turn has loaded `clack:auto-respond` (attached through `attach_integration("clack:auto-respond")`, pre-attached, or resumed)
- **THEN** the tool list SHALL include `list_auto_respond_rules`, `add_auto_respond_rule`, `update_auto_respond_rule`, `toggle_auto_respond_rule`, and `delete_auto_respond_rule`

#### Scenario: Non-admin user does not see rule tools

- **WHEN** the tool server builds the tool list for a user whose role is `member` or `dev`
- **THEN** the tool list SHALL NOT include any of the five auto-respond rule tools
- **AND** calling these tools SHALL NOT be possible from that user's session

#### Scenario: Tools require a Slack client

- **WHEN** the tool server builds tools without a Slack client in context (e.g., a non-Slack execution path)
- **THEN** the tool list SHALL NOT include the auto-respond rule tools regardless of role

#### Scenario: Tools absent until the group loads

- **WHEN** an admin's turn has not loaded `clack:auto-respond`
- **THEN** none of the five auto-respond rule tools are in the turn's tool list
- **AND** after `attach_integration("clack:auto-respond")` all five are
