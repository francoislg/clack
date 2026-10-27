# Spec Delta

## MODIFIED Requirements

### Requirement: List tool registration by mode

List tools SHALL be registered on the core group `clack:slack-files` and be in a turn's tool list once that group is loaded. In `read` mode the tool server SHALL register `read_list` and `get_list_item` for every role when a Slack client is present. In `write` mode it SHALL also register `add_list_items`, `update_list_items`, `delete_list_items` and `create_list` for roles that meet `lists.writeRole`. In `off` and `read` modes no List write tool SHALL be registered.

#### Scenario: Read mode

- **WHEN** `lists.mode` is `"read"` and an owner runs a query session that has loaded `clack:slack-files`
- **THEN** `read_list` and `get_list_item` are available
- **AND** no List write tool is

#### Scenario: Write mode below threshold

- **WHEN** `lists.mode` is `"write"`, `writeRole` is `"dev"` and a member runs a query session that has loaded `clack:slack-files`
- **THEN** `read_list` and `get_list_item` are available
- **AND** no List write tool is

#### Scenario: Write mode at threshold

- **WHEN** `lists.mode` is `"write"` and a dev runs a query session that has loaded `clack:slack-files`
- **THEN** all six List tools are available

#### Scenario: Off

- **WHEN** `lists.mode` is `"off"`
- **THEN** no List tool is registered

#### Scenario: No List-wide destructive or access tool

- **WHEN** the List tools are registered in any mode
- **THEN** no tool deletes a List, renames it, changes its columns, or changes List access other than the share described for `create_list`

#### Scenario: Tools absent until the group loads

- **WHEN** `lists.mode` is not `"off"` and a turn has not loaded `clack:slack-files` (attached through `attach_integration("clack:slack-files")`, pre-attached, or resumed)
- **THEN** no List tool is in the turn's tool list
- **AND** a turn whose current message or thread context references a Slack List starts with `clack:slack-files` loaded, so `read_list` is present without an attach
