import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { getEvent } from "../calendarApi.js";
import { toEventView } from "../eventView.js";

/** The `get_event` tool: one event of the requester's Google Calendar. */
export function createGetEventTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "get_event",
    "Read one event of the requester's Google Calendar by id (from search_calendar), with attendees, conference link and description.",
    {
      eventId: z.string().min(1).max(1024).describe("Event id from search_calendar."),
      calendar: z
        .string()
        .max(300)
        .optional()
        .describe("Calendar id from list_calendars (default: primary)."),
    },
    async (args, ctx) => {
      const fetched = await getEvent(sdk, ctx, args.calendar ?? "primary", args.eventId);
      if (!fetched.ok) return errorResult(fetched.error);
      return textResult({ event: toEventView(fetched.value) });
    },
  );
}
