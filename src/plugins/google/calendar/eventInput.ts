import type { GoogleResult } from "../googleApi.js";
import { INVALID_DATE_HINT, parseSearchDate } from "../searchDates.js";
import type { SendUpdates } from "./calendarApi.js";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** An event boundary as Google takes it: `date` for all-day, `dateTime` otherwise. */
export type EventTime = { date?: string; dateTime?: string };

type ParsedTime = { allDay: boolean; instant: string; time: EventTime };

function parseTime(name: string, value: string): GoogleResult<ParsedTime> {
  const instant = parseSearchDate(value);
  if (instant === undefined) return { ok: false, error: `Invalid ${name}: ${INVALID_DATE_HINT}` };
  const allDay = DATE_ONLY.test(value);
  return {
    ok: true,
    value: { allDay, instant, time: allDay ? { date: value } : { dateTime: value } },
  };
}

/** Event start and end from tool arguments: both YYYY-MM-DD (all-day) or both RFC 3339 date-times, end after start. */
export function toEventTimes(
  start: string,
  end: string,
): GoogleResult<{ start: EventTime; end: EventTime }> {
  const from = parseTime("start", start);
  if (!from.ok) return from;
  const to = parseTime("end", end);
  if (!to.ok) return to;
  if (from.value.allDay !== to.value.allDay) {
    return {
      ok: false,
      error: "start and end must both be dates (all-day) or both be date-times.",
    };
  }
  if (Date.parse(to.value.instant) <= Date.parse(from.value.instant)) {
    return { ok: false, error: "end must be after start." };
  }
  return { ok: true, value: { start: from.value.time, end: to.value.time } };
}

/** Google's `sendUpdates` for a tool's `notify` argument: notify only when asked. */
export function sendUpdatesFor(notify: boolean | undefined): SendUpdates {
  return notify === true ? "all" : "none";
}
