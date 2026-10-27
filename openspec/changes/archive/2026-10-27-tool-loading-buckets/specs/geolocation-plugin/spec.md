# Spec Delta

## MODIFIED Requirements

### Requirement: Isolated Geolocation Plugin

The system SHALL provide a `geolocation` plugin that registers exactly one query tool, `geolocate_ip`, at the `member` role tier on its on-demand group `geolocation:lookup`. The plugin SHALL declare no cron jobs and no Slack surface (no buttons, DMs, or Home Tab sections), and SHALL import only its own folder, the plugins-sdk façade, third-party packages, and node built-ins.

#### Scenario: Plugin registers a single member-tier tool

- **WHEN** the `geolocation` plugin is loaded
- **THEN** it registers the `geolocate_ip` tool through the handle returned by `sdk.registerToolGroup("lookup", { description })` (`mcp__geolocation_lookup__geolocate_ip`) at the `member` tier
- **AND** it registers no cron jobs and no Slack action or view handlers

#### Scenario: Plugin enabled via config

- **WHEN** `config.plugins` includes `"geolocation"`
- **AND** `"geolocation"` maps to the plugin function in the built-in registry
- **THEN** the plugin loads and `geolocation:lookup` is listed in the integrations catalog
- **AND** its tool becomes available to Claude in query mode after `attach_integration("geolocation:lookup")`
