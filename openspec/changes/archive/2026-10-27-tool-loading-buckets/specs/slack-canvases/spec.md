# Spec Delta

## MODIFIED Requirements

### Requirement: Canvas tool registration by mode

Canvas tools SHALL be registered on the core group `clack:slack-files` and be in a turn's tool list once that group is loaded. In `read` mode the tool server SHALL register `read_canvas` for every role when a Slack client is present. In `write` mode it SHALL also register `create_canvas` and `edit_canvas` for roles that meet `canvases.writeRole`. In `off` and `read` modes no canvas write tool SHALL be registered. No tool SHALL delete a canvas or change canvas access other than the `create_canvas` share.

#### Scenario: Read mode

- **WHEN** `canvases.mode` is `"read"` and an owner runs a query session that has loaded `clack:slack-files`
- **THEN** `read_canvas` is available
- **AND** `create_canvas` and `edit_canvas` are not

#### Scenario: Write mode below threshold

- **WHEN** `canvases.mode` is `"write"`, `writeRole` is `"dev"` and a member runs a query session that has loaded `clack:slack-files`
- **THEN** `read_canvas` is available
- **AND** `create_canvas` and `edit_canvas` are not

#### Scenario: Write mode at threshold

- **WHEN** `canvases.mode` is `"write"` and a dev runs a query session that has loaded `clack:slack-files`
- **THEN** `read_canvas`, `create_canvas` and `edit_canvas` are available

#### Scenario: Off

- **WHEN** `canvases.mode` is `"off"`
- **THEN** no canvas tool is registered

#### Scenario: Tools absent until the group loads

- **WHEN** `canvases.mode` is not `"off"` and a turn has not loaded `clack:slack-files` (attached through `attach_integration("clack:slack-files")`, pre-attached, or resumed)
- **THEN** no canvas tool is in the turn's tool list
- **AND** a turn whose current message or thread context references a canvas starts with `clack:slack-files` loaded, so `read_canvas` is present without an attach
