# google-calendar Specification

## Purpose
The google plugin's Calendar features: separate read and edit connection features with their own scopes, the tools that read a user's calendars and find free time, the tools that create, change and delete events, how attendees and time zones are resolved, and when guests are notified.

## Requirements

### Requirement: Calendar features
When `features.calendar` is on, the plugin SHALL register feature `calendar` (label "Google Calendar (read)", scopes `calendar.events.readonly`, `calendar.calendarlist.readonly`, `calendar.freebusy`). When `features.calendarEdit` is on, it SHALL register feature `calendar-edit` (label "Google Calendar (edit)", scope `calendar.events`). Every Calendar tool SHALL be on the on-demand group `google:calendar`, require its feature, and call Google only through `sdk.connections.fetch`.

#### Scenario: Read only
- **WHEN** a user ticks only Google Calendar (read) and connects
- **THEN** on their addressed turns `google:calendar` is in the catalog, and after `attach_integration("google:calendar")` the read tools are available as `mcp__google_calendar__*` and the edit tools are not

#### Scenario: Edit only
- **WHEN** a user ticks only Google Calendar (edit)
- **THEN** after `attach_integration("google:calendar")` the edit tools are available and the read tools are offered as a connect stub

### Requirement: Calendar data stays with the requester
No Calendar tool SHALL declare share-in-thread: every call SHALL use the requester's own connection, and no Calendar resource SHALL be recorded on the session's access grants.

#### Scenario: Another user in the thread
- **WHEN** user A lists their events in a channel thread and user B, without the feature, then asks about A's schedule
- **THEN** B's turn gets the Calendar connect stub and no Calendar tool that reads A's calendar

### Requirement: Reading calendars and events
`list_calendars` SHALL return the requester's calendars with id, name, access role and time zone, and name the primary calendar's time zone. `get_event` SHALL return one event by id. Events SHALL carry id, title, start, end, location, attendees with response status, organizer, conference link and event link.

#### Scenario: Long description
- **WHEN** an event's description exceeds 2,000 characters
- **THEN** it is cut at 2,000 characters with a note

### Requirement: Calendar search
`search_calendar` SHALL search one calendar (default `primary`) through `events.list`, recurring events expanded, returning up to `limit` events (1–50, default 20), the requester's primary time zone, and notes when nothing matched or more events exist. Optional filters: `query`, `timeMin`, `timeMax`, `updatedAfter`, `eventTypes`, `includeCancelled`, `orderBy` (start or updated). Dates take RFC 3339 with an offset or `YYYY-MM-DD` (midnight UTC).

#### Scenario: Event types
- **WHEN** `eventTypes` names focusTime and outOfOffice
- **THEN** only those types are returned; the accepted types are default, focusTime, outOfOffice, workingLocation, birthday and fromGmail

#### Scenario: Tomorrow's agenda
- **WHEN** a connected user asks what they have tomorrow
- **THEN** `search_calendar` returns tomorrow's events on their primary calendar, ordered by start

#### Scenario: Text search
- **WHEN** a user asks when the offsite is
- **THEN** `search_calendar` is called with `query: "offsite"` and returns the matching events in its time window

#### Scenario: Out of office
- **WHEN** `eventTypes` is `["outOfOffice"]`
- **THEN** only out-of-office events are returned

### Requirement: Search time window
Without `timeMin`, `search_calendar` SHALL start at the current time. Without `timeMax`, the window SHALL end 31 days after its start, or 366 days with a `query`, and the result SHALL note the window used. An explicit window SHALL be at most 31 days, or 366 days with a `query`. Invalid values SHALL be refused without calling Google, naming the argument.

#### Scenario: Range too wide
- **WHEN** `search_calendar` is called without a query and with `timeMax` more than 31 days after `timeMin`
- **THEN** the tool refuses without calling Google and states the limit

#### Scenario: Default window with a query
- **WHEN** `search_calendar` is called with only `query`
- **THEN** it searches from now to 366 days ahead and notes that window

#### Scenario: Invalid date
- **WHEN** `timeMin` is neither RFC 3339 with an offset nor `YYYY-MM-DD`, or `timeMax` is not after `timeMin`
- **THEN** the tool refuses without calling Google and names the argument

### Requirement: Finding free time
`find_free_time` SHALL take attendees (emails or Slack users; the requester is always included), `timeMin`, `timeMax` (at most 14 days apart) and `durationMinutes`, query free/busy, and return each slot of at least that duration where every attendee is free. Slots SHALL be limited to 09:00–17:00 on weekdays in the requester's primary time zone unless `anyTime` is true. Attendees whose free/busy Google can't return SHALL be listed as unknown.

#### Scenario: Two people free
- **WHEN** a user asks when they and a colleague are both free for 30 minutes this week
- **THEN** the result lists the weekday working-hour slots of 30 minutes or more where both are free

#### Scenario: Unknown availability
- **WHEN** Google reports an error for one attendee's calendar
- **THEN** that attendee is listed as unknown and the slots are computed from the others

### Requirement: Attendee resolution
Attendees SHALL be given as email addresses or Slack users (id or mention). A Slack user SHALL resolve to the email on their Slack profile. An attendee that can't be resolved SHALL make the tool refuse, naming them, without calling Google.

#### Scenario: Slack mention
- **WHEN** `create_event` is given `<@U123>` as an attendee
- **THEN** the event invites that user's Slack profile email

#### Scenario: No email available
- **WHEN** a Slack user's profile has no readable email
- **THEN** the tool refuses and names that user, asking for their email

### Requirement: Editing events
`create_event` SHALL take a title, start and end (RFC 3339 with an offset, or dates for an all-day event), and optional description, location, attendees, calendar (default `primary`) and `notify`. `update_event` SHALL change only the fields given (attendees replace the list). `delete_event` SHALL delete one event. Each edit tool SHALL stage its change for the requester's confirmation, never write on the call, and SHALL return that confirmation is pending.

#### Scenario: Confirmed write result
- **WHEN** the requester confirms a staged create, update or delete
- **THEN** the write returns the event id and link, or the deleted id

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

### Requirement: Guest notifications
Edit tools SHALL send Google's guest emails (`sendUpdates: all`) only when the call passes `notify: true`, and none otherwise (`sendUpdates: none`). The tool descriptions SHALL say to pass `notify: true` only when the user asks for invites or updates to be sent. Each result SHALL state whether guests were notified.

#### Scenario: Silent create
- **WHEN** an event with attendees is created without `notify`
- **THEN** no invitation email is sent and the result says guests were not notified

#### Scenario: Invite requested
- **WHEN** the user asks to send the invites and `notify` is true
- **THEN** Google emails the attendees and the result says they were notified

### Requirement: Calendar labels name no event content
Task-card labels of Calendar tools SHALL not include queries, titles, attendees, descriptions or event ids.

#### Scenario: Search in a public thread
- **WHEN** a requester searches their calendar for "Acquisition review" in a channel thread
- **THEN** the task card reads "Searching Google Calendar" without the query
