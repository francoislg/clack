import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { getPrimaryTimeZone, searchEvents } from "../calendarApi.js";
import { CALENDAR_EVENT_TYPES, CALENDAR_ORDER_BY, buildCalendarSearch } from "../calendarQuery.js";
import { toEventView } from "../eventView.js";

const dateArg = (what: string) =>
  z
    .string()
    .max(40)
    .optional()
    .describe(`${what}: RFC 3339 with an offset, or YYYY-MM-DD (midnight UTC).`);

/** The `search_calendar` tool: search over one of the requester's Google calendars. */
export function createSearchCalendarTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "search_calendar",
    "Search the requester's Google Calendar (one calendar, default primary), recurring events expanded. Filters: query (Google's free-text match over title, description, location, attendees and organizer), timeMin/timeMax (default: from now, 31 days ahead or 366 with a query; at most 31 days, or 366 with a query), updatedAfter, eventTypes (default, focusTime, outOfOffice, workingLocation, birthday, fromGmail), includeCancelled, orderBy (start, the default, or updated). Dates take RFC 3339 with an offset, or YYYY-MM-DD read as midnight UTC: pass an offset when the boundary matters. The result names the requester's time zone; use it for words like today or tomorrow. Outside a DM, share only what answers the question: the conversation's other members see the answer.",
    {
      calendar: z
        .string()
        .max(300)
        .optional()
        .describe("Calendar id from list_calendars (default: primary)."),
      query: z.string().min(1).max(500).optional().describe("Text to search for."),
      timeMin: dateArg("Events ending after"),
      timeMax: dateArg("Events starting before"),
      updatedAfter: dateArg("Events updated at or after"),
      eventTypes: z
        .array(z.enum(CALENDAR_EVENT_TYPES))
        .min(1)
        .max(6)
        .optional()
        .describe("Only these event types."),
      includeCancelled: z.boolean().optional().describe("Include cancelled events."),
      orderBy: z
        .enum(CALENDAR_ORDER_BY)
        .optional()
        .describe("Sort order: start (default) or updated."),
      limit: z.number().int().min(1).max(50).optional().describe("Max results, 1–50."),
    },
    async (args, ctx) => {
      const built = buildCalendarSearch(args, new Date());
      if (!built.ok) return errorResult(built.error);
      const calendar = args.calendar ?? "primary";
      const [searched, timeZone] = await Promise.all([
        searchEvents(sdk, ctx, calendar, built.value.params),
        getPrimaryTimeZone(sdk, ctx),
      ]);
      if (!searched.ok) return errorResult(searched.error);

      const events = (searched.value.items ?? []).map(toEventView);
      const notes = [...built.value.notes];
      if (events.length === 0) notes.push("Nothing matched this search.");
      if (searched.value.nextPageToken) {
        notes.push("More events match this search; narrow it to see others.");
      }
      return textResult({
        calendar,
        ...(timeZone.ok && timeZone.value !== undefined && { timeZone: timeZone.value }),
        events,
        ...(notes.length > 0 && { notes }),
      });
    },
  );
}
