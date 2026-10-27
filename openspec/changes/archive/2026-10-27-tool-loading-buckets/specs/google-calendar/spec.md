# Spec Delta

## MODIFIED Requirements

### Requirement: Calendar features
When `features.calendar` is on, the plugin SHALL register feature `calendar` (label "Google Calendar (read)", scopes `calendar.events.readonly`, `calendar.calendarlist.readonly`, `calendar.freebusy`). When `features.calendarEdit` is on, it SHALL register feature `calendar-edit` (label "Google Calendar (edit)", scope `calendar.events`). Every Calendar tool SHALL be on the on-demand group `google:calendar`, require its feature, and call Google only through `sdk.connections.fetch`.

#### Scenario: Read only
- **WHEN** a user ticks only Google Calendar (read) and connects
- **THEN** on their addressed turns `google:calendar` is in the catalog, and after `attach_integration("google:calendar")` the read tools are available as `mcp__google_calendar__*` and the edit tools are not

#### Scenario: Edit only
- **WHEN** a user ticks only Google Calendar (edit)
- **THEN** after `attach_integration("google:calendar")` the edit tools are available and the read tools are offered as a connect stub
