## ADDED Requirements

### Requirement: Staged actions with choices
`sdk.connections.stageAction` SHALL accept optional `choices`: one to three entries, each with a unique id matching `^[a-z0-9_-]{1,32}$` and a label of 1 to 75 characters, with at most one marked as highlighted. A prompt with choices SHALL show one button per choice plus Cancel instead of Confirm/Cancel; clicking a choice SHALL be the confirmation, and the executor SHALL receive the chosen id. Without choices, the prompt SHALL show Confirm/Cancel and the executor SHALL receive no choice.

#### Scenario: Choice clicked
- **WHEN** a plugin stages an action with choices accept, tentative and decline, and the requester clicks the decline button
- **THEN** the executor runs once with the payload and the choice decline, and the prompt is replaced with its result

#### Scenario: Highlighted choice
- **WHEN** an action is staged with the accept choice highlighted
- **THEN** that button is shown as the primary button and the others as plain buttons

#### Scenario: No choices
- **WHEN** a plugin stages an action without choices
- **THEN** the prompt shows Confirm and Cancel and the executor receives no choice

#### Scenario: Invalid choices
- **WHEN** a plugin stages an action with an empty choices list, four choices, a duplicate id, an id with an uppercase letter or space, an empty label, a label over 75 characters, or two highlighted choices
- **THEN** staging is refused with an error worded for Claude and no prompt is posted

#### Scenario: Someone else clicks a choice
- **WHEN** a user other than the requester clicks one of the choices
- **THEN** nothing is written and the prompt stays for the requester

#### Scenario: Unknown choice in a click
- **WHEN** a click carries a choice id the action was not staged with
- **THEN** nothing is written, the clicker gets an ephemeral notice, and the action stays pending
