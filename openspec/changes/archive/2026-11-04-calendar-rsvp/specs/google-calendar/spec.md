## ADDED Requirements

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

## MODIFIED Requirements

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
