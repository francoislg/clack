import type { GoogleResult } from "../googleApi.js";
import { INVALID_DATE_HINT, parseSearchDate } from "../searchDates.js";

/** The event types a Calendar search can filter on. */
export const CALENDAR_EVENT_TYPES = [
  "default",
  "focusTime",
  "outOfOffice",
  "workingLocation",
  "birthday",
  "fromGmail",
] as const;

/** An event type a Calendar search can filter on. */
export type CalendarEventType = (typeof CALENDAR_EVENT_TYPES)[number];

/** The result orders a Calendar search can ask for. */
export const CALENDAR_ORDER_BY = ["start", "updated"] as const;

/** A result order a Calendar search can ask for. */
export type CalendarOrderBy = (typeof CALENDAR_ORDER_BY)[number];

/** Events returned when the search names no limit. */
export const DEFAULT_SEARCH_LIMIT = 20;

/** The longest window, in days, a search without a query may cover. */
export const SPAN_DAYS = 31;

/** The longest window, in days, a search with a query may cover. */
export const QUERY_SPAN_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The filters of a Calendar search. */
export interface CalendarSearchArgs {
  query?: string;
  timeMin?: string;
  timeMax?: string;
  updatedAfter?: string;
  eventTypes?: CalendarEventType[];
  includeCancelled?: boolean;
  orderBy?: CalendarOrderBy;
  limit?: number;
}

/** Calendar `events.list` parameters, with notes for the caller about how they were read. */
export interface CalendarSearch {
  params: URLSearchParams;
  notes: string[];
}

const DATE_ARGS = ["timeMin", "timeMax", "updatedAfter"] as const;

/** Build and validate the Calendar `events.list` parameters for a search. */
export function buildCalendarSearch(
  args: CalendarSearchArgs,
  now: Date,
): GoogleResult<CalendarSearch> {
  const parsed: Partial<Record<(typeof DATE_ARGS)[number], string>> = {};
  for (const name of DATE_ARGS) {
    const value = args[name];
    if (value === undefined) continue;
    const iso = parseSearchDate(value);
    if (iso === undefined) return { ok: false, error: `Invalid ${name}: ${INVALID_DATE_HINT}` };
    parsed[name] = iso;
  }

  const cap = args.query ? QUERY_SPAN_DAYS : SPAN_DAYS;
  const start = parsed.timeMin ?? now.toISOString();
  const end = parsed.timeMax ?? new Date(Date.parse(start) + cap * DAY_MS).toISOString();
  const span = Date.parse(end) - Date.parse(start);
  if (span <= 0) return { ok: false, error: "timeMax must be after timeMin." };
  if (span > cap * DAY_MS) {
    const withQuery = args.query ? "" : ` (${QUERY_SPAN_DAYS} with a query)`;
    return {
      ok: false,
      error: `The window from timeMin to timeMax can be at most ${cap} days${withQuery}.`,
    };
  }

  const defaulted = parsed.timeMin === undefined || parsed.timeMax === undefined;
  const notes = defaulted ? [`Searched ${start} to ${end}.`] : [];

  const params = new URLSearchParams();
  params.set("singleEvents", "true");
  params.set("timeMin", start);
  params.set("timeMax", end);
  params.set("maxResults", String(args.limit ?? DEFAULT_SEARCH_LIMIT));
  if (args.query) params.set("q", args.query);
  if (parsed.updatedAfter !== undefined) params.set("updatedMin", parsed.updatedAfter);
  for (const type of new Set(args.eventTypes ?? [])) params.append("eventTypes", type);
  if (args.includeCancelled === true) params.set("showDeleted", "true");
  params.set("orderBy", args.orderBy === "updated" ? "updated" : "startTime");

  return { ok: true, value: { params, notes } };
}
