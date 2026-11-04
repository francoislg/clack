import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { CALENDAR_API_URL } from "../constants.js";
import { fetchGoogle, isApiDisabled, readGoogleJson, type GoogleResult } from "../googleApi.js";
import {
  calendarEventZod,
  calendarListEntryZod,
  calendarListZod,
  eventsListZod,
  freeBusyZod,
  type CalendarEvent,
  type CalendarListEntry,
  type EventsList,
  type FreeBusy,
} from "./calendarSchema.js";

/** Returned when Google reports the Calendar API as disabled for the Cloud project. */
export const CALENDAR_API_DISABLED_MESSAGE =
  "The Google Calendar API is not enabled for this deployment's Google Cloud project.";

/** Returned when Google refuses an event edit with 403. */
export const EVENT_PERMISSION_MESSAGE = "You don't have permission to change this event.";

/** Who Google notifies about an event change. */
export type SendUpdates = "all" | "none";

/** The event fields Clack writes on insert and patch. */
export interface EventInput {
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: { email: string }[];
}

type Sdk = Pick<ClackSdk, "connections">;
type FetchInit = Parameters<ClackSdk["connections"]["fetch"]>[3];

const readForbidden = (body: string): string | undefined =>
  isApiDisabled(body) ? CALENDAR_API_DISABLED_MESSAGE : undefined;

const READ_OPTIONS = { hideMissing: true, forbidden: readForbidden };

const editForbidden = (body: string): string =>
  isApiDisabled(body) ? CALENDAR_API_DISABLED_MESSAGE : EVENT_PERMISSION_MESSAGE;

function calendarPath(calendarId: string): string {
  return `${CALENDAR_API_URL}/calendars/${encodeURIComponent(calendarId)}`;
}

function eventPath(calendarId: string, eventId: string): string {
  return `${calendarPath(calendarId)}/events/${encodeURIComponent(eventId)}`;
}

function jsonInit(method: string, body: unknown): FetchInit {
  return {
    method,
    headers: [["content-type", "application/json"]],
    body: JSON.stringify(body),
  };
}

async function editJson(
  sdk: Sdk,
  ctx: unknown,
  url: string,
  init: FetchInit,
): Promise<GoogleResult<CalendarEvent>> {
  return readGoogleJson(sdk, ctx, url, calendarEventZod, {
    hideMissing: true,
    forbidden: editForbidden,
    init,
  });
}

/** The requester's calendar list (up to 250 entries). */
export async function listCalendars(
  sdk: Sdk,
  ctx: unknown,
): Promise<GoogleResult<{ calendars: CalendarListEntry[]; more: boolean }>> {
  const res = await readGoogleJson(
    sdk,
    ctx,
    `${CALENDAR_API_URL}/users/me/calendarList?maxResults=250`,
    calendarListZod,
    READ_OPTIONS,
  );
  if (!res.ok) return res;
  return {
    ok: true,
    value: { calendars: res.value.items ?? [], more: res.value.nextPageToken !== undefined },
  };
}

/** The time zone of the requester's primary calendar, if Google reports one. */
export async function getPrimaryTimeZone(
  sdk: Sdk,
  ctx: unknown,
): Promise<GoogleResult<string | undefined>> {
  const res = await readGoogleJson(
    sdk,
    ctx,
    `${CALENDAR_API_URL}/users/me/calendarList/primary`,
    calendarListEntryZod,
    READ_OPTIONS,
  );
  if (!res.ok) return res;
  return { ok: true, value: res.value.timeZone };
}

/** One page of a calendar's events matching `params`. */
export async function searchEvents(
  sdk: Sdk,
  ctx: unknown,
  calendarId: string,
  params: URLSearchParams,
): Promise<GoogleResult<EventsList>> {
  return readGoogleJson(
    sdk,
    ctx,
    `${calendarPath(calendarId)}/events?${params}`,
    eventsListZod,
    READ_OPTIONS,
  );
}

/** One event of a calendar. */
export async function getEvent(
  sdk: Sdk,
  ctx: unknown,
  calendarId: string,
  eventId: string,
): Promise<GoogleResult<CalendarEvent>> {
  return readGoogleJson(sdk, ctx, eventPath(calendarId, eventId), calendarEventZod, READ_OPTIONS);
}

/** Busy intervals of the calendars `ids` between `timeMin` and `timeMax`. */
export async function queryFreeBusy(
  sdk: Sdk,
  ctx: unknown,
  { timeMin, timeMax, ids }: { timeMin: string; timeMax: string; ids: string[] },
): Promise<GoogleResult<FreeBusy>> {
  return readGoogleJson(sdk, ctx, `${CALENDAR_API_URL}/freeBusy`, freeBusyZod, {
    hideMissing: false,
    forbidden: readForbidden,
    init: jsonInit("POST", { timeMin, timeMax, items: ids.map((id) => ({ id })) }),
  });
}

/** Create an event on a calendar. */
export async function insertEvent(
  sdk: Sdk,
  ctx: unknown,
  calendarId: string,
  input: EventInput,
  sendUpdates: SendUpdates,
): Promise<GoogleResult<CalendarEvent>> {
  return editJson(
    sdk,
    ctx,
    `${calendarPath(calendarId)}/events?sendUpdates=${sendUpdates}`,
    jsonInit("POST", input),
  );
}

/** Change the given fields of an event. */
export async function patchEvent(
  sdk: Sdk,
  ctx: unknown,
  calendarId: string,
  eventId: string,
  input: EventInput,
  sendUpdates: SendUpdates,
): Promise<GoogleResult<CalendarEvent>> {
  return editJson(
    sdk,
    ctx,
    `${eventPath(calendarId, eventId)}?sendUpdates=${sendUpdates}`,
    jsonInit("PATCH", input),
  );
}

/** The answers an attendee can give to an event invitation, in button order. */
export const RSVP_RESPONSE_STATUSES = ["accepted", "tentative", "declined"] as const;

/** How an attendee answers an event invitation. */
export type RsvpResponseStatus = (typeof RSVP_RESPONSE_STATUSES)[number];

/** The attendee entry an RSVP writes. */
export interface RsvpAttendee {
  email: string;
  responseStatus: RsvpResponseStatus;
  comment?: string;
}

/** Set one attendee's response to an event, leaving the other attendees untouched. */
export async function respondToEvent(
  sdk: Sdk,
  ctx: unknown,
  calendarId: string,
  eventId: string,
  attendee: RsvpAttendee,
  sendUpdates: SendUpdates,
): Promise<GoogleResult<CalendarEvent>> {
  const { email, responseStatus, comment } = attendee;
  const entry =
    comment === undefined ? { email, responseStatus } : { email, responseStatus, comment };
  return editJson(
    sdk,
    ctx,
    `${eventPath(calendarId, eventId)}?sendUpdates=${sendUpdates}`,
    jsonInit("PATCH", { attendeesOmitted: true, attendees: [entry] }),
  );
}

/** Delete an event. */
export async function deleteEvent(
  sdk: Sdk,
  ctx: unknown,
  calendarId: string,
  eventId: string,
  sendUpdates: SendUpdates,
): Promise<GoogleResult<void>> {
  const res = await fetchGoogle(
    sdk,
    ctx,
    `${eventPath(calendarId, eventId)}?sendUpdates=${sendUpdates}`,
    { hideMissing: true, forbidden: editForbidden, init: { method: "DELETE" } },
  );
  if (!res.ok) return res;
  return { ok: true, value: undefined };
}
