import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { resolveAttendees } from "../attendees.js";
import { updateEventSummary } from "../actionSummary.js";
import { UPDATE_EVENT_ACTION, stageCalendarAction, type UpdateEventPayload } from "../actions.js";
import { getEvent, type EventInput } from "../calendarApi.js";
import { sendUpdatesFor, toEventTimes } from "../eventInput.js";

export function createUpdateEventTool(
  sdk: Pick<ClackSdk, "connections" | "getSlackClient" | "t">,
  workspaceDomain: string,
) {
  return tool(
    "update_event",
    "Propose a change to an event of the requester's Google Calendar. Nothing is written on this call: the requester gets a Confirm/Cancel prompt and the event changes only when they confirm. Only the fields given change; attendees, when given, replace the whole list. Give start and end together. Google emails the attendees about the change only when notify is true: set it only when the user asks to send updates; the confirmation says whether guests were notified.",
    {
      eventId: z.string().min(1).max(1024).describe("Event id."),
      calendar: z.string().max(300).optional().describe("Calendar id (default primary)."),
      title: z.string().min(1).max(1024).optional().describe("New title."),
      start: z
        .string()
        .max(40)
        .optional()
        .describe("New start: RFC 3339 date-time with an offset, or YYYY-MM-DD."),
      end: z
        .string()
        .max(40)
        .optional()
        .describe("New end: RFC 3339 date-time with an offset, or YYYY-MM-DD."),
      description: z.string().max(8000).optional().describe("New description."),
      location: z.string().max(1024).optional().describe("New location."),
      attendees: z
        .array(z.string().max(200))
        .max(50)
        .optional()
        .describe("The whole new attendee list: emails or Slack users (<@U…> or user id)."),
      notify: z.boolean().optional().describe("Email the attendees about the change."),
    },
    async (args, ctx) => {
      if ((args.start === undefined) !== (args.end === undefined)) {
        return errorResult("Give start and end together.");
      }
      const changes = [args.title, args.start, args.description, args.location, args.attendees];
      if (changes.every((value) => value === undefined)) return errorResult("Nothing to change.");
      const patch: EventInput = {};
      if (args.start !== undefined && args.end !== undefined) {
        const times = toEventTimes(args.start, args.end);
        if (!times.ok) return errorResult(times.error);
        patch.start = times.value.start;
        patch.end = times.value.end;
      }
      if (args.attendees !== undefined) {
        const attendees = await resolveAttendees(sdk, args.attendees);
        if (!attendees.ok) {
          return errorResult(
            `Couldn't find an email for: ${attendees.unresolved.join(", ")}. Ask for their email address.`,
          );
        }
        patch.attendees = attendees.emails.map((email) => ({ email }));
      }
      if (args.title !== undefined) patch.summary = args.title;
      if (args.description !== undefined) patch.description = args.description;
      if (args.location !== undefined) patch.location = args.location;
      const calendar = args.calendar ?? "primary";
      const current = await getEvent(sdk, ctx, calendar, args.eventId);
      if (!current.ok) return errorResult(current.error);
      const payload: UpdateEventPayload = {
        calendar,
        eventId: args.eventId,
        patch,
        sendUpdates: sendUpdatesFor(args.notify),
      };
      const summary = updateEventSummary(sdk.t, workspaceDomain, {
        calendar,
        current: current.value,
        patch,
        notify: args.notify === true,
      });
      return stageCalendarAction(
        sdk,
        ctx,
        { key: UPDATE_EVENT_ACTION, payload, summary },
        "changed",
      );
    },
  );
}
