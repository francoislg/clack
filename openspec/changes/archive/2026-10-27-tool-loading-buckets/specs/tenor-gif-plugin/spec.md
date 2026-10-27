# Spec Delta

## MODIFIED Requirements

### Requirement: GIF plugin registration
The system SHALL ship a built-in `tenor-gif` plugin that follows the Clack plugin SDK contract and becomes active when `"tenor-gif"` is listed in `data/config.json → plugins`. Its tools and usage instructions SHALL live on the on-demand group `tenor-gif:gifs`, registered with `sdk.registerToolGroup("gifs", { description })`.

#### Scenario: Plugin registered in config
- **WHEN** `data/config.json` lists `"tenor-gif"` in `plugins` and the bot starts
- **THEN** the plugin loads and `tenor-gif:gifs` appears in the integrations catalog with its description
- **AND** after `attach_integration("tenor-gif:gifs")` (or a cron spec pre-attaching it) its tools are available as `mcp__tenor-gif_gifs__*` and its usage instructions are in the prompt

#### Scenario: Plugin absent from config
- **WHEN** `"tenor-gif"` is not listed in `plugins`
- **THEN** no GIF tools are registered and no GIF instructions are injected into the prompt

### Requirement: Baseline usage instructions
The plugin SHALL register its usage instructions for the `user` role on the `tenor-gif:gifs` group (via the group handle's `addInstruction`), telling Claude when and how to use `find_gif`. They SHALL load only when the group loads; the plugin SHALL register no inline instruction.

#### Scenario: Instructions loaded
- **WHEN** the plugin loads
- **THEN** a file `user/topics/tenor-gif:gifs/tenor-gif__usage.md` is registered through the group handle
- **AND** it appears in the cascading config resolver's output for a session only once `tenor-gif:gifs` is attached or pre-attached

#### Scenario: Required rules present
- **WHEN** the instructions file is rendered into the system prompt
- **THEN** it explicitly states: (a) GIF URLs MUST come from `find_gif` — never invented, (b) one GIF maximum per message, (c) GIFs are forbidden in reaction-triggered (ephemeral) responses, (d) any message containing a GIF MUST include "via Tenor" attribution

### Requirement: Trigger-mode scoping
The system SHALL prevent GIFs from appearing in reaction-triggered ephemeral responses.

#### Scenario: Reaction-triggered response
- **WHEN** Claude is responding to a reaction-trigger and the response is ephemeral (only visible to the reactor)
- **THEN** the response MUST NOT contain a GIF URL (enforced via the `tenor-gif:gifs` group instructions, which load with the tool)

#### Scenario: DM or mention response
- **WHEN** Claude is responding in a DM or @mention trigger mode
- **THEN** a GIF MAY be included when it fits the conversation, subject to the one-per-message and attribution rules

### Requirement: Tenor attribution
The plugin SHALL require visible Tenor attribution on any message that includes a GIF.

#### Scenario: Attribution text present
- **WHEN** Claude composes a response that includes a `find_gif` URL
- **THEN** the response body includes the text "via Tenor" (per the `tenor-gif:gifs` group instructions)
