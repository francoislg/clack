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
`list_calendars` SHALL return the requester's calendars with id, name, access role and time zone, and name the primary calendar's time zone. `get_event` SHALL return one event by id. Events SHALL carry id, title, start, end, location, attendees with response status, organizer, conference link, event link and, for an occurrence of a recurring event, the series id. The attendee entry that is the requester SHALL be marked as theirs.

#### Scenario: Long description
- **WHEN** an event's description exceeds 2,000 characters
- **THEN** it is cut at 2,000 characters with a note

#### Scenario: Unanswered invites
- **WHEN** the user asks which of this week's invites they have not answered
- **THEN** each event Claude reads shows the requester's own entry and its response status, so it can list those still needing a response

#### Scenario: Recurring occurrence
- **WHEN** a search returns an occurrence of a weekly meeting
- **THEN** the event carries the id of the series it belongs to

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
`create_event`, `update_event` and `delete_event` SHALL send Google's guest emails (`sendUpdates: all`) only when the call passes `notify: true`, and none otherwise (`sendUpdates: none`); their descriptions SHALL say to pass `notify: true` only when the user asks for invites or updates to be sent. `respond_to_event` SHALL notify the organizer unless the call passes `notify: false`. Each result SHALL state whether anyone was notified.

#### Scenario: Silent create
- **WHEN** an event with attendees is created without `notify`
- **THEN** no invitation email is sent and the result says guests were not notified

#### Scenario: Invite requested
- **WHEN** the user asks to send the invites and `notify` is true
- **THEN** Google emails the attendees and the result says they were notified

#### Scenario: RSVP notifies the organizer
- **WHEN** the requester accepts an invite without `notify`
- **THEN** the patch is sent with `sendUpdates: all`, and the prompt and the result say the organizer is notified

#### Scenario: Quiet RSVP
- **WHEN** the user asks to decline without telling the organizer and `notify` is false
- **THEN** the patch is sent with `sendUpdates: none`, and the prompt and the result say Clack did not ask Google to notify the organizer

### Requirement: Calendar labels name no event content
Task-card labels of Calendar tools SHALL not include queries, titles, attendees, descriptions or event ids.

#### Scenario: Search in a public thread
- **WHEN** a requester searches their calendar for "Acquisition review" in a channel thread
- **THEN** the task card reads "Searching Google Calendar" without the query

### Requirement: Responding to invitations
With Google Calendar (edit), `respond_to_event` SHALL take an event id and optional calendar (default `primary`), `response` (accepted, tentative or declined), `comment`, `series` and `notify`. It SHALL stage a prompt offering Accept, Maybe and Decline buttons plus Cancel, write nothing on the call, and return that the response is pending. The clicked button SHALL set the requester's own response and comment and nothing else on the event.

#### Scenario: Accept from the prompt
- **WHEN** a user asks Clack to accept tomorrow's "Design review" invite and clicks Accept
- **THEN** their response on that event becomes accepted, and the prompt is replaced with the outcome and the event link

#### Scenario: Response inferred from the request
- **WHEN** the user says "decline the Friday sync" and Claude passes `response: declined`
- **THEN** the prompt highlights Decline, and clicking Accept instead records accepted

#### Scenario: Asked without a response
- **WHEN** the user asks Clack to RSVP to an invite without saying how
- **THEN** the prompt offers the three buttons with none highlighted

#### Scenario: Comment
- **WHEN** the user declines with "I'm out that day"
- **THEN** that comment is stored on their response and shown in the prompt

#### Scenario: Other guests untouched
- **WHEN** the requester responds to an event with ten guests
- **THEN** no other guest's entry or response changes and no other event field changes

#### Scenario: Cancel
- **WHEN** the requester clicks Cancel
- **THEN** nothing is written and the prompt says the response was cancelled

#### Scenario: No permission to respond
- **WHEN** Google answers 403 to the response patch
- **THEN** the prompt is replaced with a result saying they don't have permission to respond to that event, and the response is not reported as recorded

### Requirement: RSVP scope
Without `series`, `respond_to_event` SHALL answer the one event or occurrence it is given. With `series: true`, it SHALL answer the recurring series that occurrence belongs to, and SHALL refuse when the event is not part of a series. The prompt SHALL say whether it answers this occurrence or every occurrence.

#### Scenario: One occurrence
- **WHEN** the user declines next Tuesday's occurrence of a weekly meeting
- **THEN** only that occurrence is declined and the other occurrences keep their response

#### Scenario: Whole series
- **WHEN** the user accepts a weekly meeting with `series: true`
- **THEN** the response patch targets the series event, and the prompt says it applies to every occurrence

#### Scenario: Google refuses the series write
- **WHEN** Google answers the series patch with an error
- **THEN** the result relays the failure and no occurrence is written instead

#### Scenario: Series on a single event
- **WHEN** `series: true` is passed for an event that is not recurring
- **THEN** the tool refuses and says the event is not part of a series

### Requirement: RSVP needs an invitation
`respond_to_event` SHALL refuse when the requester is not a guest of the event, or is its organizer, and say which.

#### Scenario: Requester's own event
- **WHEN** the user asks to accept an event they organised
- **THEN** the tool refuses and says they are the organizer

#### Scenario: Not invited
- **WHEN** the event on the given calendar does not list the requester as a guest
- **THEN** the tool refuses and says they are not a guest

#### Scenario: Read-only connection
- **WHEN** a user with only Google Calendar (read) asks Clack to accept an invite
- **THEN** `respond_to_event` is offered only as a connect stub and nothing is written
