# connection-feature-children Specification

## Purpose
Lets one connection feature split into children discovered from its bound MCP server's tool groups, so admins gate each group separately while users keep one grant and one login.

## Requirements

### Requirement: Children declaration
A feature spec MAY declare `children` with `mcpMeta` (the `tools/list` `_meta` key names for a child's `key`, `label` and `description`) and `mcpQueryParam` (the URL query parameter that selects children). Registration SHALL refuse a malformed declaration with an error naming the feature. A feature without `children` SHALL behave as a feature with no children.

#### Scenario: Declared children
- **WHEN** a plugin registers `workspace` with `children: { mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" }, mcpQueryParam: "tools" }`
- **THEN** the registration succeeds and the feature has no children until discovery runs

#### Scenario: Missing query parameter
- **WHEN** a plugin declares `children` without `mcpQueryParam`
- **THEN** the registration is refused with an error naming the feature

#### Scenario: Empty key name
- **WHEN** a plugin declares `children` whose `mcpMeta.key` is an empty string
- **THEN** the registration is refused with an error naming the feature

#### Scenario: No child defaults
- **WHEN** a plugin declares `children`
- **THEN** the declaration carries no Where or Minimum role values, and every discovered child starts Same as its feature

### Requirement: Children discovered on Connect
After each successful Connect for a provider, whether the redirect was pasted or claimed from the OAuth relay, core SHALL, for each of its features declaring `children`, granted by the new grant and bound to a connection-bound server, list that server's tools with the new access token and without the query parameter, and build the children from the declared `_meta` keys: one per distinct key, with the label and description of its first tool. The list SHALL replace the feature's stored children.

#### Scenario: Groups discovered
- **WHEN** a user connects and the bound server lists tools whose `_meta.group` values are `accounts`, `accounts` and `users`
- **THEN** the feature's stored children are `accounts` and `users`, each with the label and description from its first tool

#### Scenario: Tool without the key
- **WHEN** a listed tool has no `_meta`, or its key value is not a string matching `^[a-z0-9-]+$`
- **THEN** that tool adds no child and a warning naming the tool is logged

#### Scenario: Group removed upstream
- **WHEN** a later Connect lists no tool in the `licences` group
- **THEN** `licences` is no longer a child, and its stored permission values are kept but not applied

#### Scenario: Feature not granted
- **WHEN** a user connects without ticking the feature
- **THEN** no discovery runs for that feature and its stored children are unchanged

### Requirement: Failed discovery keeps the earlier children
A discovery that fails (network error, error response, or no tool carrying the key) SHALL log a warning without the access token, keep the feature's earlier children, and SHALL NOT fail or delay the Connect's success message.

#### Scenario: Server unreachable
- **WHEN** a user connects and the bound server does not answer
- **THEN** the Connect succeeds, the earlier children stay, and a warning names the feature

#### Scenario: Error response
- **WHEN** the bound server answers `tools/list` with an error status
- **THEN** the Connect succeeds, the earlier children stay, and a warning names the feature

#### Scenario: No tool carries the key
- **WHEN** the bound server lists tools but none has a valid `_meta` key value
- **THEN** the earlier children stay and a warning names the feature

### Requirement: Discovered children persisted
Discovered children SHALL be stored per feature, with the time of discovery, in a state file read through a permissive schema: an unreadable file or entry SHALL be logged and treated as no children, never deleted. Stored children SHALL apply from the next turn and across restarts.

#### Scenario: Next turn
- **WHEN** a discovery stores new children while Clack runs
- **THEN** the next turn evaluates the new children, with no restart

#### Scenario: Restart
- **WHEN** Clack restarts after a discovery
- **THEN** the feature has the discovered children before any new Connect

#### Scenario: Corrupt state file
- **WHEN** the children file is not valid JSON
- **THEN** every feature has no children, a warning is logged, and the file is left in place

### Requirement: Usable children per turn
In a turn where a feature with stored children has a usable grant, core SHALL evaluate each child's permissions against the turn's facts in place of the feature's own permissions, which reach the children only as their defaults. The feature SHALL be usable for the turn only when at least one child is. A feature with no stored children SHALL be evaluated as a feature without children.

#### Scenario: Scheduled run
- **WHEN** a scheduled job fires and only `accounts` has Scheduled jobs in its Where value
- **THEN** only `accounts` is usable for the run

#### Scenario: No usable child
- **WHEN** every child's Minimum role is `admin` and a member with a usable grant addresses Clack
- **THEN** the feature is not usable for the turn and its stub says no part of it is available to them

#### Scenario: Before discovery
- **WHEN** a feature declaring children has no stored children
- **THEN** its parent permissions alone decide the turn, and the server is attached without the query parameter
