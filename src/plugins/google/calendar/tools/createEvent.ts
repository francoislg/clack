import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { resolveAttendees } from "../attendees.js";
import { createEventSummary } from "../actionSummary.js";
import { CREATE_EVENT_ACTION, stageCalendarAction, type CreateEventPayload } from "../actions.js";
import type { EventInput } from "../calendarApi.js";
import { sendUpdatesFor, toEventTimes } from "../eventInput.js";

export function createCreateEventTool(
  sdk: Pick<ClackSdk, "connections" | "getSlackClient" | "t">,
  workspaceDomain: string,
) {
  return tool(
    "create_event",
    "Propose an event for the requester's Google Calendar (default primary). Nothing is written on this call: the requester gets a Confirm/Cancel prompt and the event is created only when they confirm. start and end are RFC 3339 date-times with an offset, or YYYY-MM-DD dates for an all-day event (end is the day after the last day). Attendees are emails or Slack users (<@U…> or user id). Google emails the attendees only when notify is true: set it only when the user asks to send the invitation; the confirmation says whether guests were notified.",
    {
      title: z.string().min(1).max(1024).describe("Event title."),
      start: z
        .string()
        .max(40)
        .describe("Start: RFC 3339 date-time with an offset, or YYYY-MM-DD."),
      end: z.string().max(40).describe("End: RFC 3339 date-time with an offset, or YYYY-MM-DD."),
      description: z.string().max(8000).optional().describe("Event description."),
      location: z.string().max(1024).optional().describe("Event location."),
      attendees: z
        .array(z.string().max(200))
        .max(50)
        .optional()
        .describe("Emails or Slack users (<@U…> or user id)."),
      calendar: z.string().max(300).optional().describe("Calendar id (default primary)."),
      notify: z.boolean().optional().describe("Email the attendees the invitation."),
    },
    async (args, ctx) => {
      const times = toEventTimes(args.start, args.end);
      if (!times.ok) return errorResult(times.error);
      const attendees = await resolveAttendees(sdk, args.attendees ?? []);
      if (!attendees.ok) {
        return errorResult(
          `Couldn't find an email for: ${attendees.unresolved.join(", ")}. Ask for their email address.`,
        );
      }
      const { emails } = attendees;
      const input: EventInput = {
        summary: args.title,
        start: times.value.start,
        end: times.value.end,
      };
      if (args.description !== undefined) input.description = args.description;
      if (args.location !== undefined) input.location = args.location;
      if (emails.length > 0) input.attendees = emails.map((email) => ({ email }));
      const payload: CreateEventPayload = {
        calendar: args.calendar ?? "primary",
        input,
        sendUpdates: sendUpdatesFor(args.notify),
      };
      const summary = createEventSummary(sdk.t, workspaceDomain, {
        calendar: payload.calendar,
        input,
        notify: args.notify === true,
      });
      return stageCalendarAction(
        sdk,
        ctx,
        { key: CREATE_EVENT_ACTION, payload, summary },
        "created",
      );
    },
  );
}
