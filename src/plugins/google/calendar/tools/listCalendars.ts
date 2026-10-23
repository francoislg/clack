import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { listCalendars } from "../calendarApi.js";

/** The `list_calendars` tool: the requester's Google calendars. */
export function createListCalendarsTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "list_calendars",
    "List the requester's Google calendars with id, name, access role and time zone, and their primary calendar's time zone. Use an id with search_calendar or get_event.",
    {},
    async (_args, ctx) => {
      const listed = await listCalendars(sdk, ctx);
      if (!listed.ok) return errorResult(listed.error);
      const entries = listed.value.calendars;
      const calendars = entries.map((entry) => ({
        id: entry.id,
        name: entry.summaryOverride ?? entry.summary,
        accessRole: entry.accessRole,
        timeZone: entry.timeZone,
        ...(entry.primary === true && { primary: true }),
      }));
      const primaryTimeZone = entries.find((entry) => entry.primary === true)?.timeZone;
      return textResult({
        primaryTimeZone,
        calendars,
        ...(listed.value.more && { notes: ["More calendars exist than are listed here."] }),
      });
    },
  );
}
