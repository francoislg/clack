import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { INVALID_DATE_HINT, parseSearchDate } from "../../searchDates.js";
import { getPrimaryTimeZone, queryFreeBusy } from "../calendarApi.js";
import { resolveAttendees } from "../attendees.js";
import { freeSlots, type Interval } from "../freeTime.js";

const MAX_SPAN_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SLOTS = 50;

const DESCRIPTION =
  "Find times when the requester and the given people are all free for at least durationMinutes, " +
  "between timeMin and timeMax (at most 14 days apart). Slots are limited to weekdays 09:00–17:00 " +
  "in the requester's time zone unless anyTime is true. " +
  "People whose availability Google can't return are listed under unknown and left out of the computation.";

const dateArg = (what: string) =>
  z.string().max(40).describe(`${what}: RFC 3339 with an offset, or YYYY-MM-DD (midnight UTC).`);

/** The `find_free_time` tool: common free time of the requester and other people. */
export function createFindFreeTimeTool(sdk: Pick<ClackSdk, "connections" | "getSlackClient">) {
  return tool(
    "find_free_time",
    DESCRIPTION,
    {
      attendees: z
        .array(z.string().max(200))
        .max(20)
        .optional()
        .describe("Emails or Slack users (<@U…> or user id). The requester is always included."),
      timeMin: dateArg("Window start"),
      timeMax: dateArg("Window end"),
      durationMinutes: z.number().int().min(5).max(480).describe("Meeting length in minutes."),
      anyTime: z
        .boolean()
        .optional()
        .describe("Allow slots outside weekdays 09:00–17:00 in the requester's time zone."),
    },
    async (args, ctx) => {
      const timeMin = parseSearchDate(args.timeMin);
      if (timeMin === undefined) return errorResult(`Invalid timeMin: ${INVALID_DATE_HINT}`);
      const timeMax = parseSearchDate(args.timeMax);
      if (timeMax === undefined) return errorResult(`Invalid timeMax: ${INVALID_DATE_HINT}`);
      const window: Interval = { start: Date.parse(timeMin), end: Date.parse(timeMax) };
      if (window.end <= window.start) return errorResult("timeMax must be after timeMin.");
      if (window.end - window.start > MAX_SPAN_DAYS * DAY_MS) {
        return errorResult(
          `The window from timeMin to timeMax can be at most ${MAX_SPAN_DAYS} days.`,
        );
      }

      const resolved = await resolveAttendees(sdk, args.attendees ?? []);
      if (!resolved.ok) {
        const names = resolved.unresolved.join(", ");
        return errorResult(`Couldn't find an email for: ${names}. Ask for their email address.`);
      }

      const tz = await getPrimaryTimeZone(sdk, ctx);
      if (!tz.ok) return errorResult(tz.error);
      const freeBusy = await queryFreeBusy(sdk, ctx, {
        timeMin,
        timeMax,
        ids: ["primary", ...resolved.emails],
      });
      if (!freeBusy.ok) return errorResult(freeBusy.error);

      const busy: Interval[] = [];
      const unknown: string[] = [];
      for (const [id, calendar] of Object.entries(freeBusy.value.calendars ?? {})) {
        if ((calendar.errors ?? []).length > 0) {
          unknown.push(id === "primary" ? "you" : id);
          continue;
        }
        for (const block of calendar.busy ?? []) {
          busy.push({ start: Date.parse(block.start), end: Date.parse(block.end) });
        }
      }

      const all = freeSlots(busy, window, args.durationMinutes, {
        timeZone: tz.value ?? "UTC",
        anyTime: args.anyTime === true,
      });
      const slots = all.slice(0, MAX_SLOTS).map((slot) => ({
        start: new Date(slot.start).toISOString(),
        end: new Date(slot.end).toISOString(),
      }));
      const notes = ["Times are UTC; convert them to the requester's time zone."];
      if (all.length > MAX_SLOTS) notes.push(`Only the first ${MAX_SLOTS} slots are listed.`);
      if (all.length === 0) notes.push("No common free time in this window.");
      return textResult({
        timeZone: tz.value,
        slots,
        ...(unknown.length > 0 && { unknown }),
        notes,
      });
    },
  );
}
