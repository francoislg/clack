import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { resolveAttendees } from "../attendees.js";
import { insertEvent, type EventInput } from "../calendarApi.js";
import { sendUpdatesFor, toEventTimes } from "../eventInput.js";
import { toEventView } from "../eventView.js";

export function createCreateEventTool(sdk: Pick<ClackSdk, "connections" | "getSlackClient">) {
  return tool(
    "create_event",
    "Create an event on the requester's Google Calendar (default primary). start and end are RFC 3339 date-times with an offset, or YYYY-MM-DD dates for an all-day event (end is the day after the last day). Attendees are emails or Slack users (<@U…> or user id). Google emails the attendees only when notify is true: set it only when the user asks to send the invitation; the result says whether guests were notified.",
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
      const created = await insertEvent(
        sdk,
        ctx,
        args.calendar ?? "primary",
        input,
        sendUpdatesFor(args.notify),
      );
      if (!created.ok) return errorResult(created.error);
      return textResult({
        event: toEventView(created.value),
        guestsNotified: args.notify === true && emails.length > 0,
      });
    },
  );
}
