## MODIFIED Requirements

### Requirement: Fallback Instruction for Skill() Misuse

The AVAILABLE SKILL PACKS catalog block SHALL state, whenever it lists at least one pack, that the listed packs' skills are not `Skill("<name>")` names, and that a `Skill("<name>")` call answered with an "unknown skill" error SHALL lead Claude to check the listed packs and try `load_skill("<pack>", "<name>")` before giving up.

#### Scenario: Fallback rule present in default configuration

- **GIVEN** at least one lazy skill pack is listed
- **WHEN** the AVAILABLE SKILL PACKS block is built
- **THEN** it contains the `Skill()`-vs-`load_skill` distinction and the fallback behavior

#### Scenario: Rule absent without packs

- **GIVEN** no lazy skill pack is listed
- **WHEN** the prompt is built
- **THEN** the fallback rule does not appear

#### Scenario: Baseline instructions don't repeat it

- **WHEN** `data/default_configuration/user/integrations.md` is read
- **THEN** it does not describe skill packs
