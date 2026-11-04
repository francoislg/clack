# Tasks

## 1. Staged actions with choices (core + SDK)

- [x] 1.1 Add optional `choices` to the `stageAction` type in `src/plugins-sdk/sdk.ts` and the optional third `choice` parameter to the `registerAction` executor type (and `ConnectionActionExecutor` in `src/connections/registry.ts`); update the JSDoc. Verify: `npm run typecheck` and `npm run typecheck:external-plugin` pass.
- [x] 1.2 In `src/connections/pendingActions.ts`, validate `choices` with a zod schema (1–3, ids `^[a-z0-9_-]{1,32}$`, unique, labels 1–75 chars, at most one highlighted), store the choice ids on the pending action, and render one `connection_action_choice:<id>` button per choice plus Cancel (highlighted → `style: "primary"`); without choices keep Confirm/Cancel. Unit tests in `pendingActions.test.ts` cover each invalid case refused with no prompt posted, the rendered blocks with and without choices, and the highlighted style.
- [x] 1.3 In `src/slack/handlers/connectionActionButtons.ts`, match the choice prefix, reject a choice id the action was not staged with (logged, action stays pending), and pass the chosen id to the executor; Confirm passes none. Unit tests in `connectionActionButtons.test.ts`: choice click runs the executor once with the choice, unknown choice writes nothing and keeps the action, non-requester click on a choice is refused, Confirm still passes no choice.
- [x] 1.4 Pass the executor's choice through `src/plugins-sdk/internal/factory.ts`; extend the factory's existing connection tests to assert the third argument reaches the plugin executor.

## 2. Event view

- [x] 2.1 Parse `recurringEventId` in `src/plugins/google/calendar/calendarSchema.ts` and emit `seriesId` plus `you: true` on the requester's attendee in `eventView.ts`. Tests in `calendarSchema.test.ts` and `eventView.test.ts` cover both fields present and absent.

## 3. `respond_to_event`

- [x] 3.1 Add `respondToEvent(sdk, ctx, calendar, eventId, attendee, sendUpdates)` to `calendarApi.ts`, sending `PATCH …?sendUpdates=…` with exactly `{ attendeesOmitted: true, attendees: [{ email, responseStatus, comment? }] }`. `calendarApi.test.ts` asserts the URL, method and exact body, and the 403 permission mapping.
- [x] 3.2 Add the RSVP payload zod schema, `RESPOND_EVENT_ACTION` and its executor to `actions.ts`: maps the choice to `responseStatus`, refuses a missing/unknown choice with the generic failure, and reports the response and whether the organizer was notified. Tests in `actions.test.ts` mock `calendarApi` and assert the call and the result text for each choice and for `notify` on/off.
- [x] 3.3 Add the RSVP prompt summary to `actionSummary.ts` (event title and time, this occurrence vs every occurrence, comment, organizer-notified line), escaped like the other summaries. Tests in `actionSummary.test.ts`.
- [x] 3.4 Create `src/plugins/google/calendar/tools/respondToEvent.ts`: reads the event, resolves the series with `series: true` (refusing a non-recurring event), finds the `self` attendee (refusing not-a-guest and organizer), and stages the payload with the Accept/Maybe/Decline choices, highlighting `response`. `notify` defaults to notifying. Tool description in English for Claude, naming `you` and `seriesId`. Tests in `respondToEvent.test.ts` cover every refusal, the staged payload and choices, the highlight, the series id, and that the result says the response is pending.
- [x] 3.5 Register the tool on the `google:calendar` group behind `calendar-edit` in `src/plugins/google/index.ts`, add it to the group description, and add its label (no event content) plus the button labels, summary and result strings to the plugin's EN/FR dictionary in `src/plugins/google/i18n.ts`. Verify: `plugin.test.ts` asserts the registration and feature gate; `i18n.test.ts` parity passes; `src/tools/servedToolSchemas.integration.test.ts` passes.

## 4. Docs and verification

- [x] 4.1 Document choices on `stageAction` and the executor's `choice` argument in `docs/plugin-connections.md`, and `respond_to_event` (buttons, series, notify default, no new scope) in `docs/google-plugin.md`. Verify by reading both sections against the specs.
- [x] 4.2 Run `npm run check` (all type-checks, lint, format, full suite including the plugin boundary and i18n guards).
- [ ] 4.3 Smoke test on the VM with a real Google invite, after deploy on the user's go: accept one occurrence, decline a series, decline with `notify: false`. Record in `docs/google-plugin.md` whether Google accepted the series patch and whether the organizer got an email in the quiet case.
- [x] 4.4 Run `openspec validate calendar-rsvp --strict`.
