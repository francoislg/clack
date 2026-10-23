# Design

## Context

- The google plugin (`src/plugins/google/`) registers provider `google` and, when `features.docs` is on, feature `docs` with `search_docs` and `read_doc`. `index.ts` returns early when Docs is off, so nothing after it could register.
- Google calls go through `fetchGoogle` / `parseGoogleJson` / `GoogleResult` / `googleStatusError` in `docs/drive.ts`, which are already provider-wide in behavior.
- Core gates a tool on `requires.connection: { provider, feature }`.
  - Addressed turns with the feature get the tool.
  - Addressed turns without it get a `connect_<provider>_<feature>` stub.
  - Other turns get nothing.
- Each handler receives the `TurnContext` (`requesterId`, `conversation`, `callId`).
- `sdk.users.get` returns `{ userId, displayName }` only; `sdk.getSlackClient()` gives the raw client for `users.info`, whose `profile.email` needs the optional `users:read.email` scope.
- The Calendar API lives on `www.googleapis.com/calendar/v3`, already in `apiHosts`. The scopes come from Google's method references:
  - `calendarList.get/list` accept `calendar.calendarlist.readonly`;
  - `freebusy.query` accepts `calendar.freebusy`;
  - `events.list/get` accept `calendar.events.readonly`;
  - `events.insert/patch/delete` accept `calendar.events`.

## Goals / Non-Goals

**Goals:**
- Read and edit as separately granted features.
- Tools that keep time-zone and guest-email behavior explicit.
- No core change.

**Non-Goals:**
- Managing calendars (creating them, sharing them, ACLs).
- Recurrence editing (an update applies to the one event id given).
- Reminders, colors, working locations.
- Sharing calendar data in a thread.
- A confirm-button flow for edits.

## Decisions

1. **Shared Google helpers move up.** `docs/drive.ts` becomes `src/plugins/google/googleApi.ts` (same exports); the Docs modules and their tests import from there. `calendar/` imports it too. There is no re-export shim.

2. **Feature registration per flag.** `index.ts`:
   1. Registers the provider.
   2. Then, independently: when `docs`, its feature, tools and reference kind; when `calendar`, the read feature and read tools; when `calendarEdit`, the edit feature and edit tools.

   Feature builders live in `provider.ts` (`buildCalendarFeature`, `buildCalendarEditFeature`) with constants `CALENDAR_FEATURE_KEY = "calendar"`, `CALENDAR_EDIT_FEATURE_KEY = "calendar-edit"` and the four scope URLs.

3. **Modules** under `src/plugins/google/calendar/`:
   - `calendarSchema.ts`: permissive zod schemas for calendarList entries, events, freebusy responses.
   - `calendarApi.ts`: one function per Google call, returning `GoogleResult`:
     - `listCalendars`, `getPrimaryTimeZone`;
     - `searchEvents(calendarId, params)`: `events.list` with the `URLSearchParams` built by `calendarQuery.ts`;
     - `getEvent`, `queryFreeBusy`;
     - `insertEvent`, `patchEvent`, `deleteEvent` (each taking `sendUpdates`).
   - `eventView.ts`: maps a Google event to the trimmed result shape (id, title, start, end, location, attendees with response status, organizer, conference link, html link, description cut at 2,000 characters).
   - `attendees.ts`: `resolveAttendees(sdk, inputs)`. An email (simple `x@y.z` check) passes through. A Slack id or `<@U…>` mention resolves via `sdk.getSlackClient()?.users.info` → `profile.email`. It returns `{ ok, emails }` or `{ ok: false, unresolved: string[] }`.
   - `freeTime.ts`: a pure function `freeSlots(busyByPerson, window, durationMinutes, { timeZone, anyTime })`. It merges busy intervals, subtracts them from the window, clips to 09:00–17:00 Mon–Fri in `timeZone` via `Intl.DateTimeFormat` unless `anyTime`, and keeps slots of at least the duration.
   - `calendarQuery.ts`: `buildCalendarSearch(args, now)`, pure, the Calendar twin of `docs/driveQuery.ts`. It validates and returns `GoogleResult<{ params, notes }>`:
     - dates: `YYYY-MM-DD` read as midnight UTC, or RFC 3339 with an offset, normalized with `toISOString()`, the same rules as `driveQuery`;
     - window: `timeMin` defaults to `now`; `timeMax` defaults to `timeMin` + 31 days, or + 366 days with a `query`, with the note "Searched <timeMin> to <timeMax>.". An explicit span over the cap, or `timeMax` ≤ `timeMin`, is refused, naming the argument;
     - params: `singleEvents=true`, `timeMin`, `timeMax`, `maxResults` = limit, plus each filter only when given: `q`, `updatedMin` (from `updatedAfter`), one `eventTypes` param per type, `showDeleted=true` (from `includeCancelled`), `orderBy` = `startTime` (default) or `updated`.
   - `tools/*.ts`: one file per tool (`listCalendars`, `searchCalendar`, `getEvent`, `findFreeTime`, `createEvent`, `updateEvent`, `deleteEvent`).

4. **Time zones.** Tools take RFC 3339 instants with an offset, or `YYYY-MM-DD` for all-day events. `list_calendars`, `search_calendar` and `find_free_time` include the requester's primary calendar `timeZone` in their result, so Claude interprets "tomorrow" in the right zone. `find_free_time` fetches it for clipping. The primary time zone comes from `calendarList/primary`, a read scope. The edit tools don't read it: a timed event's RFC 3339 offset fixes its instant, and an all-day event takes dates.

5. **Guest emails.** `notify?: boolean` maps to `sendUpdates=all` when true, else `none`. The tool description tells Claude to set it only when the user asks for invites or updates to be sent, and every edit result carries `guestsNotified: boolean`.

6. **Error mapping.** Each call uses `fetchGoogle` with `hideMissing: true`:
   - 404 → "not found or you don't have access";
   - a 403 that Google reports as `forbidden` / `requiredAccessLevel` on edits → "you don't have permission to change this event";
   - a disabled Calendar API (`SERVICE_DISABLED` / `accessNotConfigured`) → "The Google Calendar API is not enabled for this deployment's Google Cloud project".

   The disabled-API check moves from `docsApi.ts` into `googleApi.ts` as `isApiDisabled(body)`, so both features use it.

7. **Limits.** `search_calendar`: span ≤ 31 days, or ≤ 366 days with a `query`; `limit` 1–50 (default 20). `find_free_time`: span ≤ 14 days, ≤ 20 attendees (the free/busy maximum is 50 calendars), `durationMinutes` 5–480. Validation runs in the handler before any call. Tool schemas use no `z.record` or `.default()`.

8. **Labels.** Tool labels go through `sdk.t`, naming what's being fetched:
   - "Reading Google Calendar events {timeMin}–{timeMax}"
   - "Finding free time for {attendees}"
   - "Creating calendar event {title}"
   - and so on.

## Risks / Trade-offs

- **Silent edits by default:** a guest added without `notify` isn't emailed, which matches "only when asked" but may surprise someone expecting an invite. The result always says whether guests were notified, so Claude can tell the user.
- **Profile email:** Slack-to-email resolution depends on `users:read.email` and on the Slack profile email matching the Google account. An unresolved user is refused, never guessed.
- **Read without edit:** a user who grants only `calendar-edit` can create events but not list them. The Home Tab labels make the split visible.
- **Free time:** free/busy for people outside the domain usually returns errors, which are reported as unknown.
