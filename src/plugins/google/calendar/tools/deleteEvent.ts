import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { deleteEventSummary } from "../actionSummary.js";
import { DELETE_EVENT_ACTION, stageCalendarAction, type DeleteEventPayload } from "../actions.js";
import { getEvent } from "../calendarApi.js";
import { sendUpdatesFor } from "../eventInput.js";

export function createDeleteEventTool(
  sdk: Pick<ClackSdk, "connections" | "t">,
  workspaceDomain: string,
) {
  return tool(
    "delete_event",
    "Propose deleting one event (one occurrence for an instance id) from the requester's Google Calendar. Nothing is written on this call: the requester gets a Confirm/Cancel prompt and the event is deleted only when they confirm. Google emails the attendees a cancellation only when notify is true: set it only when the user asks; the confirmation says whether guests were notified.",
    {
      eventId: z.string().min(1).max(1024).describe("Event id."),
      calendar: z.string().max(300).optional().describe("Calendar id (default primary)."),
      notify: z.boolean().optional().describe("Email the attendees a cancellation."),
    },
    async (args, ctx) => {
      const calendar = args.calendar ?? "primary";
      const current = await getEvent(sdk, ctx, calendar, args.eventId);
      if (!current.ok) return errorResult(current.error);
      const payload: DeleteEventPayload = {
        calendar,
        eventId: args.eventId,
        sendUpdates: sendUpdatesFor(args.notify),
      };
      if (current.value.summary !== undefined) payload.title = current.value.summary;
      const summary = deleteEventSummary(sdk.t, workspaceDomain, {
        calendar,
        current: current.value,
        notify: args.notify === true,
      });
      return stageCalendarAction(
        sdk,
        ctx,
        { key: DELETE_EVENT_ACTION, payload, summary },
        "deleted",
      );
    },
  );
}
