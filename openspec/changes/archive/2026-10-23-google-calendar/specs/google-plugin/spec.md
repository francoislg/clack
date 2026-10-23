## MODIFIED Requirements

### Requirement: Plugin config
The google plugin SHALL read `data/plugins/google/config.json` (`{ enabled, workspaceDomain, features: { docs, calendar, calendarEdit } }`, with `docs` defaulting to `true` and both Calendar flags to `false`), seeding `enabled: false` when absent. When disabled, it SHALL register nothing. Each feature flag SHALL register its feature and tools independently of the others. A config that can't load, or an enabled one with an empty `workspaceDomain`, SHALL leave it inert and record a plugin load error. A valid change SHALL soft-restart the plugins; an invalid one SHALL keep the loaded config and DM the owner.

#### Scenario: Seeded default
- **WHEN** the plugin starts with no config file
- **THEN** a config with `enabled: false` is written and nothing is registered

#### Scenario: Feature turned off
- **WHEN** an admin sets `features.docs` to false
- **THEN** a soft restart is requested, and after it the docs feature, its tools and its reference kind are no longer registered

#### Scenario: Calendar without Docs
- **WHEN** `features.docs` is false and `features.calendar` is true
- **THEN** the Calendar read feature and its tools are registered and nothing of Docs is

#### Scenario: Empty workspace domain
- **WHEN** the plugin is enabled with an empty `workspaceDomain`
- **THEN** no provider, feature, tool or reference kind is registered and a load error naming the empty domain is shown in the Home Tab's plugin status

#### Scenario: Invalid config on change
- **WHEN** `config.json` is edited into an invalid shape
- **THEN** no restart is requested, the loaded config keeps running, and the owner is DMed
