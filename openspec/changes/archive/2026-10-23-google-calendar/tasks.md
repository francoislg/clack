## 1. Shared Google helpers

- [x] 1.1 Move `src/plugins/google/docs/drive.ts` and `drive.test.ts` to `src/plugins/google/googleApi.ts` / `googleApi.test.ts` (same exports), and update every import (Docs modules, tests). Move the disabled-API check from `docs/docsApi.ts` into `googleApi.ts` as `isApiDisabled(body)`, with its tests, and use it from `docsApi.ts`.

## 2. Config and registration

- [x] 2.1 `src/plugins/google/config.ts`: `features` gains `calendar` and `calendarEdit` (both default `false`). Update `DEFAULT_CONFIG`, `sameConfig`, and config tests.
- [x] 2.2 `constants.ts`: add the feature keys and the four Calendar scope URLs, plus `CALENDAR_API_URL = "https://www.googleapis.com/calendar/v3"`. `provider.ts`: add `buildCalendarFeature(label)` and `buildCalendarEditFeature(label)`, with tests.
- [x] 2.3 `index.ts`: register the provider, then each enabled feature with its tools independently (Docs no longer returns early). `i18n.ts`: add the feature labels and tool labels in EN and FR. Extend `plugin.test.ts`: Calendar without Docs, edit without read, all off.

## 3. Calendar API layer

- [x] 3.1 Create `calendar/calendarSchema.ts` (permissive zod schemas for calendarList, events, freebusy) with tests.
- [x] 3.2 Create `calendar/calendarApi.ts` (design Decision 3; Decision 6 error mapping) with `calendarApi.test.ts`, passing `{ connections: { fetch: vi.fn<ClackSdk["connections"]["fetch"]>() } }`. Cover URLs and query params, `sendUpdates` and each error mapping.
- [x] 3.4 Create `calendar/calendarQuery.ts` (design Decision 3, `buildCalendarSearch`) with `calendarQuery.test.ts`: each filter alone, the default window with and without a query and its note, the span caps, `timeMax` ≤ `timeMin`, each invalid date naming its argument, `YYYY-MM-DD` read as midnight UTC, several event types, `orderBy` updated.
- [x] 3.3 Create `calendar/eventView.ts` (trimmed event shape, 2,000-character description cut) with tests.

## 4. Attendees and free time

- [x] 4.1 Create `calendar/attendees.ts` (`resolveAttendees`: email pass-through, Slack id or mention via `users.info` profile email, unresolved list) with tests using `createSlackClientMock()` through the SDK's `getSlackClient`.
- [x] 4.2 Create `calendar/freeTime.ts` (`freeSlots`, pure) with tests:
  - merging overlapping busy times;
  - a window edge;
  - weekday 09:00–17:00 clipping in a non-UTC zone, including a DST change day;
  - `anyTime`;
  - minimum duration;
  - an unknown attendee excluded.

## 5. Tools

- [x] 5.1 Read tools in `calendar/tools/`: `list_calendars`, `search_calendar`, `get_event`, `find_free_time`, each with a unit test file mocking `calendarApi` (and `calendarQuery` / `attendees` / `freeTime` where used) at the module boundary. Cover a refusal from validation making no call, the 14-day and attendee caps of `find_free_time`, the notes, and the time zone in results.
- [x] 5.2 Edit tools in `calendar/tools/`: `create_event`, `update_event`, `delete_event`, each with a unit test file. Cover `notify` mapped to `sendUpdates`, `guestsNotified` in results, attendee refusal, the 403 permission message, and update changing only the given fields.
- [x] 5.3 Create `calendar/calendar.integration.test.ts`. With only `connections.fetch` faked by URL, it lists events, finds free time for two people, creates an event silently and with `notify`, and gets a disabled Calendar API refusal.
- [x] 5.4 Run `src/tools/servedToolSchemas.integration.test.ts` and `src/plugins-core/pluginBoundary.guard.test.ts`, and fix anything they report.

## 6. Docs

- [x] 6.1 `docs/google-plugin.md`:
  - setup: enable the Google Calendar API and add the four Calendar scopes to the consent screen;
  - config: `features.calendar` and `features.calendarEdit`;
  - usage: the read and edit tools, invites only when asked, nothing shared in a thread;
  - troubleshooting: Calendar API not enabled.
- [x] 6.2 `CLAUDE.md` Google plugin bullet: add the `calendar` and `calendar-edit` features with their scopes and tools, and note that guest emails are sent only on `notify`.

## 7. Verify

- [x] 7.1 `npm run check`
- [x] 7.2 `openspec validate google-calendar --strict`
