import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { deleteEvent } from "../calendarApi.js";
import { sendUpdatesFor } from "../eventInput.js";

export function createDeleteEventTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "delete_event",
    "Delete one event (one occurrence for an instance id) from the requester's Google Calendar. Google emails the attendees a cancellation only when notify is true: set it only when the user asks; the result's guestsNotified says whether Google was asked to email the guests.",
    {
      eventId: z.string().min(1).max(1024).describe("Event id."),
      calendar: z.string().max(300).optional().describe("Calendar id (default primary)."),
      notify: z.boolean().optional().describe("Email the attendees a cancellation."),
    },
    async (args, ctx) => {
      const deleted = await deleteEvent(
        sdk,
        ctx,
        args.calendar ?? "primary",
        args.eventId,
        sendUpdatesFor(args.notify),
      );
      if (!deleted.ok) return errorResult(deleted.error);
      return textResult({ deleted: args.eventId, guestsNotified: args.notify === true });
    },
  );
}
