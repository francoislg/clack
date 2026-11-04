import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { CALENDAR_API_URL } from "../constants.js";
import { googleStatusError, NO_ACCESS_MESSAGE } from "../googleApi.js";
import {
  CALENDAR_API_DISABLED_MESSAGE,
  deleteEvent,
  EVENT_PERMISSION_MESSAGE,
  getEvent,
  getPrimaryTimeZone,
  insertEvent,
  listCalendars,
  patchEvent,
  queryFreeBusy,
  respondToEvent,
  searchEvents,
} from "./calendarApi.js";
import { createFakeConnections } from "../testHelpers.connections.js";

const CTX = { sentinel: "turn-context" };
const CAL_ID = "team/cal@group.calendar.google.com";
const EVENT_ID = "ev/1";
const ENC_CAL = encodeURIComponent(CAL_ID);
const ENC_EVENT = encodeURIComponent(EVENT_ID);
const JSON_HEADERS: [string, string][] = [["content-type", "application/json"]];
const DISABLED_BODY = JSON.stringify({ error: { details: [{ reason: "SERVICE_DISABLED" }] } });
const FORBIDDEN_BODY = JSON.stringify({ error: { errors: [{ reason: "forbidden" }] } });
const EVENT = { id: "ev/1", summary: "Standup", start: { dateTime: "2026-10-23T09:00:00-04:00" } };
const INPUT = { summary: "Standup", attendees: [{ email: "a@example.com" }] };

function response(body: string, status: number) {
  return { ok: true as const, status, headers: [], body };
}

describe("calendarApi", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: createFakeConnections(fetch) };
  });

  describe("listCalendars", () => {
    it("fetches the calendar list and returns its items", async () => {
      const items = [{ id: "primary@example.com", summary: "Me", primary: true }];
      fetch.mockResolvedValueOnce(response(JSON.stringify({ items }), 200));
      const result = await listCalendars(sdk, CTX);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/users/me/calendarList?maxResults=250`,
      );
      expect(result).toEqual({ ok: true, value: { calendars: items, more: false } });
    });

    it("reports more calendars when Google sends a next page token", async () => {
      const items = [{ id: "primary@example.com", summary: "Me", primary: true }];
      fetch.mockResolvedValueOnce(response(JSON.stringify({ items, nextPageToken: "next" }), 200));
      expect(await listCalendars(sdk, CTX)).toEqual({
        ok: true,
        value: { calendars: items, more: true },
      });
    });

    it("returns an empty list when Google sends no items", async () => {
      fetch.mockResolvedValueOnce(response("{}", 200));
      expect(await listCalendars(sdk, CTX)).toEqual({
        ok: true,
        value: { calendars: [], more: false },
      });
    });

    it("reports a disabled API", async () => {
      fetch.mockResolvedValueOnce(response(DISABLED_BODY, 403));
      expect(await listCalendars(sdk, CTX)).toEqual({
        ok: false,
        error: CALENDAR_API_DISABLED_MESSAGE,
      });
    });
  });

  describe("getPrimaryTimeZone", () => {
    it("returns the primary calendar's time zone", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify({ timeZone: "America/Toronto" }), 200));
      const result = await getPrimaryTimeZone(sdk, CTX);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/users/me/calendarList/primary`,
      );
      expect(result).toEqual({ ok: true, value: "America/Toronto" });
    });

    it("returns undefined when Google reports no time zone", async () => {
      fetch.mockResolvedValueOnce(response("{}", 200));
      expect(await getPrimaryTimeZone(sdk, CTX)).toEqual({ ok: true, value: undefined });
    });
  });

  describe("searchEvents", () => {
    it("fetches the encoded calendar's events with the params", async () => {
      const body = { items: [EVENT], nextPageToken: "next", timeZone: "UTC" };
      fetch.mockResolvedValueOnce(response(JSON.stringify(body), 200));
      const params = new URLSearchParams({ q: "standup", singleEvents: "true" });
      const result = await searchEvents(sdk, CTX, CAL_ID, params);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/calendars/${ENC_CAL}/events?q=standup&singleEvents=true`,
      );
      expect(result).toEqual({ ok: true, value: body });
    });
  });

  describe("getEvent", () => {
    it("fetches the encoded event", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(EVENT), 200));
      const result = await getEvent(sdk, CTX, CAL_ID, EVENT_ID);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/calendars/${ENC_CAL}/events/${ENC_EVENT}`,
      );
      expect(result).toEqual({ ok: true, value: EVENT });
    });

    it("maps a 404 to no access", async () => {
      fetch.mockResolvedValueOnce(response("", 404));
      expect(await getEvent(sdk, CTX, CAL_ID, EVENT_ID)).toEqual({
        ok: false,
        error: NO_ACCESS_MESSAGE,
      });
    });

    it("maps a 403 with another reason to no access", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(await getEvent(sdk, CTX, CAL_ID, EVENT_ID)).toEqual({
        ok: false,
        error: NO_ACCESS_MESSAGE,
      });
    });
  });

  describe("queryFreeBusy", () => {
    const query = {
      timeMin: "2026-10-23T00:00:00Z",
      timeMax: "2026-10-24T00:00:00Z",
      ids: ["a@example.com", "b@example.com"],
    };

    it("posts the window and calendar ids and returns the busy intervals", async () => {
      const body = {
        calendars: { "a@example.com": { busy: [{ start: query.timeMin, end: query.timeMax }] } },
      };
      fetch.mockResolvedValueOnce(response(JSON.stringify(body), 200));
      const result = await queryFreeBusy(sdk, CTX, query);
      expect(fetch).toHaveBeenCalledWith(CTX, "google", `${CALENDAR_API_URL}/freeBusy`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({
          timeMin: query.timeMin,
          timeMax: query.timeMax,
          items: [{ id: "a@example.com" }, { id: "b@example.com" }],
        }),
      });
      expect(result).toEqual({ ok: true, value: body });
    });

    it("reports a disabled API", async () => {
      fetch.mockResolvedValueOnce(response(DISABLED_BODY, 403));
      expect(await queryFreeBusy(sdk, CTX, query)).toEqual({
        ok: false,
        error: CALENDAR_API_DISABLED_MESSAGE,
      });
    });

    it("reports a non-disabled 403 as a status error", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(await queryFreeBusy(sdk, CTX, query)).toEqual({
        ok: false,
        error: googleStatusError(403),
      });
    });

    it("reports a 404 as a status error", async () => {
      fetch.mockResolvedValueOnce(response("", 404));
      expect(await queryFreeBusy(sdk, CTX, query)).toEqual({
        ok: false,
        error: googleStatusError(404),
      });
    });
  });

  describe("insertEvent", () => {
    it("posts the event with sendUpdates and returns the created event", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(EVENT), 200));
      const result = await insertEvent(sdk, CTX, CAL_ID, INPUT, "all");
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/calendars/${ENC_CAL}/events?sendUpdates=all`,
        { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(INPUT) },
      );
      expect(result).toEqual({ ok: true, value: EVENT });
    });

    it("reports a disabled API", async () => {
      fetch.mockResolvedValueOnce(response(DISABLED_BODY, 403));
      expect(await insertEvent(sdk, CTX, CAL_ID, INPUT, "none")).toEqual({
        ok: false,
        error: CALENDAR_API_DISABLED_MESSAGE,
      });
    });

    it("reports another 403 as a permission error", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(await insertEvent(sdk, CTX, CAL_ID, INPUT, "none")).toEqual({
        ok: false,
        error: EVENT_PERMISSION_MESSAGE,
      });
    });
  });

  describe("patchEvent", () => {
    it("patches the encoded event with sendUpdates and returns it", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(EVENT), 200));
      const result = await patchEvent(sdk, CTX, CAL_ID, EVENT_ID, INPUT, "none");
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/calendars/${ENC_CAL}/events/${ENC_EVENT}?sendUpdates=none`,
        { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(INPUT) },
      );
      expect(result).toEqual({ ok: true, value: EVENT });
    });

    it("reports a 403 as a permission error", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(await patchEvent(sdk, CTX, CAL_ID, EVENT_ID, INPUT, "all")).toEqual({
        ok: false,
        error: EVENT_PERMISSION_MESSAGE,
      });
    });

    it("maps a 404 to no access", async () => {
      fetch.mockResolvedValueOnce(response("", 404));
      expect(await patchEvent(sdk, CTX, CAL_ID, EVENT_ID, INPUT, "all")).toEqual({
        ok: false,
        error: NO_ACCESS_MESSAGE,
      });
    });
  });

  describe("respondToEvent", () => {
    const EVENT_URL = `${CALENDAR_API_URL}/calendars/${ENC_CAL}/events/${ENC_EVENT}`;

    it("patches only the requester's attendee entry with sendUpdates=all and returns the event", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(EVENT), 200));
      const result = await respondToEvent(
        sdk,
        CTX,
        CAL_ID,
        EVENT_ID,
        { email: "me@example.com", responseStatus: "accepted" },
        "all",
      );
      expect(fetch).toHaveBeenCalledWith(CTX, "google", `${EVENT_URL}?sendUpdates=all`, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({
          attendeesOmitted: true,
          attendees: [{ email: "me@example.com", responseStatus: "accepted" }],
        }),
      });
      expect(result).toEqual({ ok: true, value: EVENT });
    });

    it("includes the comment and honours sendUpdates=none", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(EVENT), 200));
      await respondToEvent(
        sdk,
        CTX,
        CAL_ID,
        EVENT_ID,
        { email: "me@example.com", responseStatus: "declined", comment: "Out sick" },
        "none",
      );
      expect(fetch).toHaveBeenCalledWith(CTX, "google", `${EVENT_URL}?sendUpdates=none`, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({
          attendeesOmitted: true,
          attendees: [{ email: "me@example.com", responseStatus: "declined", comment: "Out sick" }],
        }),
      });
    });

    it("reports a 403 as a permission error", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(
        await respondToEvent(
          sdk,
          CTX,
          CAL_ID,
          EVENT_ID,
          { email: "me@example.com", responseStatus: "tentative" },
          "all",
        ),
      ).toEqual({ ok: false, error: EVENT_PERMISSION_MESSAGE });
    });
  });

  describe("deleteEvent", () => {
    it("deletes the encoded event with sendUpdates and accepts an empty 204", async () => {
      fetch.mockResolvedValueOnce(response("", 204));
      const result = await deleteEvent(sdk, CTX, CAL_ID, EVENT_ID, "all");
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${CALENDAR_API_URL}/calendars/${ENC_CAL}/events/${ENC_EVENT}?sendUpdates=all`,
        { method: "DELETE" },
      );
      expect(result).toEqual({ ok: true, value: undefined });
    });

    it("reports a disabled API", async () => {
      fetch.mockResolvedValueOnce(response(DISABLED_BODY, 403));
      expect(await deleteEvent(sdk, CTX, CAL_ID, EVENT_ID, "none")).toEqual({
        ok: false,
        error: CALENDAR_API_DISABLED_MESSAGE,
      });
    });

    it("reports another 403 as a permission error", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(await deleteEvent(sdk, CTX, CAL_ID, EVENT_ID, "none")).toEqual({
        ok: false,
        error: EVENT_PERMISSION_MESSAGE,
      });
    });
  });
});
