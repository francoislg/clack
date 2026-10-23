# Proposal

## Why

People ask Clack about their schedule ("what do I have tomorrow?", "when are Ana and I both free?") and to put things in it ("book 30 minutes with the team Thursday"). The google plugin already holds each user's Google connection; Calendar fits it as two more features, read and edit, so a user grants only the access they want.

## What Changes

- Two new connection features on the Google provider, each with its own scopes:
  - `calendar` "Google Calendar (read)": `calendar.events.readonly`, `calendar.calendarlist.readonly`, `calendar.freebusy`.
  - `calendar-edit` "Google Calendar (edit)": `calendar.events`.
- Read tools (require `calendar`):
  - `list_calendars`, with the requester's primary time zone;
  - `search_calendar`, shaped like `search_drive`: Calendar's own `events.list` filters (text query, time window, updated-after, event types, cancelled events, sort by start or update), recurring events expanded, a default window and notes;
  - `get_event`;
  - `find_free_time` (common free slots for the requester and named people).
- Edit tools (require `calendar-edit`): `create_event`, `update_event`, `delete_event`.
  - Guests get Google's emails only when the call passes `notify: true`, which Claude sets only when the user asks for invites or updates to be sent.
- Attendees are given as emails or Slack users; a Slack user resolves to their Slack profile email, and a person who can't be resolved is refused, never guessed.
- Calendar data is never shared in a thread: every call uses the requester's own connection, on addressed turns only.
- Config gains `features.calendar` and `features.calendarEdit` (both default `false`); turning Docs off no longer stops other features from registering.
- **BREAKING** (operators): enabling Calendar needs the Google Calendar API enabled in the Cloud project and the three read scopes plus `calendar.events` added to the OAuth consent screen.

## Capabilities

### New Capabilities
- `google-calendar`: the Calendar read and edit features, their tools, attendee resolution, time zones, and invite behavior.

### Modified Capabilities
- `google-plugin`: the config's `features` adds `calendar` and `calendarEdit`, and each feature registers independently of the others.

## Impact

- Code:
  - New `src/plugins/google/calendar/` (API calls, tools, attendee resolution, free-time computation).
  - `src/plugins/google/docs/drive.ts` (the shared fetch/parse helpers) moves to `src/plugins/google/googleApi.ts`.
  - Changed: `index.ts` (feature registration), `config.ts`, `provider.ts` (feature builders), `constants.ts`, `i18n.ts` (feature labels, tool labels).
- APIs: Google Calendar API v3 on `www.googleapis.com` (already in `apiHosts`).
- Docs: `docs/google-plugin.md` (setup scopes, Calendar API, tools), `CLAUDE.md` (Google plugin bullet).
- No core change.
