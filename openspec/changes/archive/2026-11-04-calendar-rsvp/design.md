# Design

## Context

- Calendar edit tools stage a write with `sdk.connections.stageAction(ctx, { key, payload, summary })`. Core (`src/connections/pendingActions.ts`) keeps the pending action in memory for 24h and posts a prompt with two buttons, `connection_action_confirm` and `connection_action_cancel`, whose value is the pending id. `src/slack/handlers/connectionActionButtons.ts` checks the clicker is the requester, re-checks the grant, claims the action once and runs the executor registered with `sdk.connections.registerAction(key, executor)` inside a call context, so `connections.fetch` works.
- The executor signature is `(payload, ctx) => ConnectionActionResult`; the factory (`src/plugins-sdk/internal/factory.ts`) passes plugin calls straight to core.
- Google's events resource accepts `attendeesOmitted: true` on a patch to update only the participant's own response; `attendees[].self` (read-only) marks the entry of the calendar the copy lives on. `events.patch` accepts the `calendar.events` scope the edit feature already holds.
- `search_calendar` expands recurring events (`singleEvents=true`), so the ids Claude holds are occurrence ids; `recurringEventId` on each occurrence names the series. `calendarSchema.ts` does not parse it today, and `eventView.ts` drops `self`.

## Goals / Non-Goals

**Goals:**
- The choice-button prompt is a generic staged-action feature, not a Google special case, so other plugins can stage multi-choice writes.
- An RSVP patch can never touch another guest or another field.

**Non-Goals:**
- "This and following occurrences": Google implements it by splitting the series, which an attendee cannot do.
- Proposing a new time to the organizer.
- Changing how `create_event`, `update_event` or `delete_event` prompt.

## Decisions

### Choices are an optional field on `stageAction`

`stageAction(ctx, { key, payload, summary, choices? })` with `choices: { id: string; label: string; highlighted?: boolean }[]` (1 to 3, ids `^[a-z0-9_-]{1,32}$`, unique, labels non-empty and at most 75 characters, the Slack button text limit, at most one highlighted). Core validates them with a zod schema and refuses with a Claude-worded error, like the existing summary checks. Labels are the plugin's localized text (`sdk.t`).

The executor gains a third argument: `(payload, ctx, choice: string | undefined)`. Existing executors ignore it; nothing else changes for them.

Alternatives: a separate `stageChoiceAction` method (two near-identical entry points to keep in sync); letting the plugin post its own buttons through `sdk.registerAction` (the executor would run without the core-issued call context, so `connections.fetch`, the requester check and the grant re-check would all have to be rebuilt in the plugin).

### Choice buttons carry the choice in the action id

Each choice button gets `action_id: connection_action_choice:<choiceId>` and the pending id as `value`; Cancel keeps `connection_action_cancel`. Slack requires unique action ids within an actions block, which this satisfies, and the existing handler's pattern widens to match the prefix. The pending action stores its choice ids; a click whose choice is not among them is logged and gets an ephemeral "no longer available" notice, leaving the action pending. The highlighted choice gets `style: "primary"`.

The result view (`resultBlocks`) is unchanged: the summary plus the executor's text, which for an RSVP names the chosen response.

### `respond_to_event` reads first, then stages one minimal patch

At call time the tool fetches the event (`getEvent`) on the given calendar and:
1. With `series: true`, takes `recurringEventId`, refusing when it is absent, and fetches the series event so the prompt shows the series title.
2. Finds the attendee with `self: true`; refuses when there is none (not a guest) or when it is also the organizer.
3. Stages the payload `{ calendar, eventId (occurrence or series), email (the self entry's email), comment?, sendUpdates }` with choices `accepted`, `tentative`, `declined` (labels Accept / Maybe / Decline), highlighting `response` when given.

The executor maps the choice to `responseStatus` and sends `PATCH events/{id}?sendUpdates=…` with exactly `{ attendeesOmitted: true, attendees: [{ email, responseStatus, comment? }] }` through a new `respondToEvent` in `calendarApi.ts`. A missing or unknown choice returns the generic failure text. The payload is parsed with a zod schema, like the other calendar payloads.

Alternative: extending `update_event` with a `response` field. Rejected: `update_event` replaces the guest list and stages Confirm/Cancel; mixing an attendee-only write into it makes the "nothing else changes" guarantee depend on which fields Claude happened to pass.

### Notification default

`sendUpdates` is `all` unless `notify === false`, matching Google's own UI, where an RSVP tells the organizer. The prompt's summary and the result both say whether the organizer will be / was notified. The other edit tools keep `notify: true` as opt-in.

### Event view

`calendarEventZod` parses `recurringEventId`; `toEventView` emits it as `seriesId`, and marks the requester's attendee view with `you: true` (from `self`). The tool description of `respond_to_event` tells Claude that `you` is the requester's entry and `seriesId` is what `series: true` answers.

### Tool placement

`respond_to_event` registers on the existing `google:calendar` group behind the `calendar-edit` feature, `member` role, with a task-card label that names no event content. The group description (`src/plugins/google/index.ts`) lists it; the plugin has no calendar instruction file to update.

## Risks / Trade-offs

- [Organizer emails with `sendUpdates: none`] Google's docs do not say whether a response with `sendUpdates=none` still emails the organizer, or only updates their calendar. → The quiet-mode wording claims only what Clack controls ("Clack did not ask Google to notify the organizer"), never that no email goes out. The live smoke test (task 4.3) records what Google does in `docs/google-plugin.md`.
- [Series RSVP as a guest] Patching the series event as an attendee is how Google's UI answers "all events", but it is unverified through the API. → If Google refuses, the result relays its error and nothing falls back to writing occurrences; the live smoke test records the outcome in `docs/google-plugin.md`.
- [Pending actions live in memory] A restart between staging and the click loses the prompt, as for every staged action today. → Unchanged; the click reports the action expired.
- [Executor signature change] Out-of-repo plugins compiled against the two-argument executor type still type-check, since the third parameter is optional for them to declare. → `typecheck:external-plugin` covers it.

## Migration Plan

No data, scope or manifest change. Deploy as usual; users with Google Calendar (edit) get the tool on their next turn that attaches `google:calendar`. Rollback is a plain redeploy; prompts staged by the new tool expire with the process.
