# tool-loading Specification

## Purpose
Decides which tools and instructions a query turn carries, so that every tool's cost to each turn is a deliberate choice made where the tool is registered.

## Requirements

### Requirement: Every Tool Has One Loading Bucket

Every query-mode tool registration, core or plugin, SHALL belong to exactly one loading bucket: inline, on-demand group, or cron-only group. The bucket SHALL follow from how the tool is registered, and a tool SHALL NOT be registrable without one. A tool needed in two groups SHALL be registered in each, under each group's full name. Role, config and connection gates SHALL apply within every bucket.

#### Scenario: An inline tool is in every allowed turn

- **WHEN** a turn's role and config gates allow an inline tool
- **THEN** the tool is in the turn's initial tool list, whatever integrations are attached

#### Scenario: A group tool is absent until its group loads

- **WHEN** a turn starts and a tool's group is neither attached, pre-attached nor named by the turn's cron spec
- **THEN** the tool is not in the turn's tool list

#### Scenario: Gates still apply inside a loaded group

- **WHEN** a `dev` requester attaches a group holding an admin-only tool
- **THEN** the group's tools at `dev` and below load
- **AND** the admin-only tool does not

### Requirement: On-Demand Groups Are Attachable

An on-demand group SHALL have a description, SHALL appear in the integrations catalog of every query turn whose role can use at least one of its tools, and SHALL load through `attach_integration(<owner>:<group>)` or as a pre-attached topic. Loading a group SHALL load its tools and its topic instructions together.

#### Scenario: Attaching a group brings tools and instructions

- **WHEN** Claude calls `attach_integration("clack:scheduling")`
- **THEN** the scheduling tools become available in the same turn
- **AND** the result carries the `scheduling` topic instructions

#### Scenario: A group with no usable tool is not listed

- **WHEN** a `member` turn builds its catalog and every tool in `clack:admin` requires `admin`
- **THEN** `clack:admin` does not appear in the catalog

### Requirement: Cron-Only Groups Are Not Attachable

A cron-only group SHALL NOT appear in the integrations catalog and SHALL NOT load through `attach_integration`. It SHALL load only at the start of a cron turn whose spec names it.

#### Scenario: attach_integration refuses a cron-only group

- **WHEN** Claude calls `attach_integration("trivia:rounds")` in an interactive turn
- **THEN** the call fails with a result saying the integration is not available
- **AND** no `trivia:rounds` tool is loaded

#### Scenario: The cron spec loads its group

- **WHEN** a trivia question cron fires with a spec naming `trivia:rounds`
- **THEN** the `trivia:rounds` tools are in the turn's initial tool list

### Requirement: Implicit Plugin Topic

Each plugin SHALL have a topic named after the plugin. That topic SHALL load whenever any of the plugin's groups loads, and on every cron turn of a spec the plugin owns. It SHALL NOT load on its own, and it SHALL NOT appear in the integrations catalog.

#### Scenario: Attaching a group also loads the plugin topic

- **WHEN** Claude attaches `trivia:management`
- **THEN** the `trivia` topic instructions load together with the `trivia:management` topic instructions

#### Scenario: A plugin cron turn loads its plugin topic

- **WHEN** a casual-talk cron fires
- **THEN** the `casual-talk` topic instructions are in the turn's prompt without the spec listing them

#### Scenario: No bare plugin topic

- **WHEN** Claude calls `attach_integration("trivia")`
- **THEN** the call fails with a result naming the plugin's attachable groups

### Requirement: Core Tool Groups

The core tool set SHALL be split into one inline set and these on-demand groups: `clack:scheduling`, `clack:admin`, `clack:auto-respond`, `clack:investigations`, `clack:skills-authoring`, `clack:slack-files` and `clack:history`. Each group SHALL carry the topic instructions for its tools.

#### Scenario: Scheduling tools need the group

- **WHEN** a user asks in a DM to set up a weekly reminder and no group is attached
- **THEN** the turn's initial tool list holds no scheduling tool
- **AND** the catalog lists `clack:scheduling`

#### Scenario: The inline set covers the answer path

- **WHEN** any query turn starts
- **THEN** its tool list includes `submit_response`, `attach_integration`, `recall`, `remember`, `list_repositories`, `fetch_slack_message` and `fetch_channel_messages`, as their gates allow

### Requirement: Referenced Slack Files Load Their Group

A query turn whose referenced Slack items include a Slack List or canvas SHALL start with `clack:slack-files` loaded, so the reader the reference names is present.

#### Scenario: A message linking a List

- **WHEN** a user's message contains a Slack List URL and `lists.mode` is `read`
- **THEN** the turn starts with `read_list` and `get_list_item` loaded

#### Scenario: No reference, no group

- **WHEN** a turn's referenced items hold no List and no canvas
- **THEN** `clack:slack-files` is not loaded at session start

#### Scenario: Reference to a feature that is off

- **WHEN** a message references a Slack List and `lists.mode` is `off`
- **THEN** `clack:slack-files` is not loaded at session start for that reference

### Requirement: Inline Budget

The served schemas of the inline set SHALL stay under a total byte budget, and each inline tool under a per-tool budget, measured for an owner turn with every config gate open and every plugin loaded. Baseline instructions SHALL stay under their own byte budget.

#### Scenario: A new inline tool exceeds the budget

- **WHEN** a change registers an inline tool that pushes the inline total over the budget
- **THEN** the full test suite fails, naming the total, the budget and the largest inline tools

#### Scenario: Baseline text grows past its budget

- **WHEN** a shipped or plugin baseline instruction pushes the baseline total over its budget
- **THEN** the full test suite fails, naming the largest baseline files

### Requirement: Boot Report of Inline Budget

At boot and on every soft restart, the system SHALL measure the live inline set and baseline instructions against their budgets and SHALL DM the owner when either is exceeded, naming the largest contributors and their plugins. The check SHALL NOT block boot.

#### Scenario: An external plugin registers a large inline tool

- **WHEN** an external plugin's inline tools push the live inline total over budget
- **THEN** the owner receives one DM naming that plugin and its largest inline tools
- **AND** the bot finishes booting

#### Scenario: Plugin baseline instructions exceed the budget

- **WHEN** a plugin's inline instructions push the live baseline total over budget at boot
- **THEN** the owner receives one DM naming the largest baseline files and their plugins
- **AND** the bot finishes booting
