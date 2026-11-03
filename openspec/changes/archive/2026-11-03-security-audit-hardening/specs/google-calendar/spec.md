## MODIFIED Requirements

### Requirement: Editing events
`create_event` SHALL take a title, start and end (RFC 3339 with an offset, or dates for an all-day event), and optional description, location, attendees, calendar (default `primary`) and `notify`. `update_event` SHALL change only the fields given (attendees replace the list). `delete_event` SHALL delete one event. Each edit tool SHALL stage its change for the requester's confirmation, never write on the call, and SHALL return that confirmation is pending. The confirmed write SHALL return the event id and link, or the deleted id.

#### Scenario: Create
- **WHEN** a user asks Clack to book "Planning" tomorrow 14:00–14:30 with a colleague and clicks Confirm
- **THEN** the event is created on their primary calendar with that attendee, and the confirmation reply gives its link

#### Scenario: No permission on the event
- **WHEN** Google answers 403 for an event the requester can't edit
- **THEN** the confirmation reply says they don't have permission to change it

#### Scenario: Injected edit
- **WHEN** content Claude read steers it to call `create_event` with an outside guest and a description holding private text
- **THEN** nothing is written to Google until the requester clicks Confirm on a prompt showing the calendar, title, time, every guest, the notify choice and the description

#### Scenario: Someone else clicks Confirm
- **WHEN** a user other than the requester clicks Confirm
- **THEN** nothing is written and the prompt stays for the requester

#### Scenario: Grant no longer usable at the click
- **WHEN** the requester clicks Confirm after disconnecting or losing the edit feature
- **THEN** nothing is written and the reply says the connection is not usable

#### Scenario: Cancel
- **WHEN** the requester clicks Cancel
- **THEN** nothing is written and the prompt says the change was cancelled

## ADDED Requirements

### Requirement: Calendar labels name no event content
Task-card labels of Calendar tools SHALL not include queries, titles, attendees, descriptions or event ids.

#### Scenario: Search in a public thread
- **WHEN** a requester searches their calendar for "Acquisition review" in a channel thread
- **THEN** the task card reads "Searching Google Calendar" without the query
