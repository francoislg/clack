# Proposal

## Why

A user who has Google Calendar (edit) can create, change and delete their events through Clack, but cannot answer an invitation someone else sent. `update_event` writes only title, times, description, location and a replacement guest list, so it cannot set the requester's own response, and the event view does not say which guest is the requester, so Claude cannot even tell which invites are unanswered. The edit feature's `calendar.events` scope already covers the write, so this needs no new scope and no reconnect.

## What Changes

- New Calendar (edit) tool `respond_to_event`: answers an invitation on the requester's calendar with Accepted, Tentative or Declined, for one occurrence or, with `series: true`, the whole recurring series, with an optional comment for the organizer. It writes only the requester's own attendee entry (`attendeesOmitted`), never the rest of the event.
- The organizer is notified of the response by default; `notify: false` keeps it quiet. This is the opposite default from the other edit tools, because a response is addressed to the organizer.
- The RSVP prompt shows the three responses as buttons (plus Cancel) instead of Confirm/Cancel: clicking a response is both the choice and the confirmation. The response Claude inferred from the request, when it gave one, is the highlighted button.
- Staged connection actions (`sdk.connections.stageAction`) gain optional choices: a plugin can stage an action whose prompt offers up to three labelled buttons beside Cancel, and the executor receives the chosen one. Actions staged without choices keep their Confirm/Cancel prompt.
- The event view marks the requester's own attendee entry and carries the event's `recurringEventId`, so Claude can tell which invites are unanswered and whether an event is part of a series.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `google-calendar`: adds the RSVP requirement; the event view gains the requester's own entry and the series id; guest notifications distinguish the RSVP's organizer default from the other edit tools.
- `plugin-connections`: staged actions can offer labelled choices whose click is the confirmation.

## Impact

- `src/connections/pendingActions.ts`, `src/slack/handlers/connectionActionButtons.ts`, `src/connections/registry.ts` (executor signature), `src/plugins-sdk/sdk.ts` (`stageAction` / `registerAction` types) and the SDK wiring in `src/plugins-sdk/internal/`.
- Google plugin: new `src/plugins/google/calendar/tools/respondToEvent.ts`, `calendarApi.ts` (response patch), `actions.ts` (executor and payload schema), `actionSummary.ts`, `calendarSchema.ts` / `eventView.ts` (`recurringEventId`, own entry), `index.ts` registration, and the plugin's EN/FR dictionary.
- Docs: `docs/google-plugin.md`, `docs/plugin-connections.md`.
- No new OAuth scope, no manifest change, no migration. Users with only Google Calendar (read) cannot respond.
