import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk, TurnContext } from "../../../plugins-sdk/sdk.js";
import { createTestClackSdk } from "../../../plugins-sdk/testHelpers.js";
import { GOOGLE_DICTIONARY } from "../i18n.js";
import { createFakeConnections } from "../testHelpers.connections.js";
import {
  CREATE_EVENT_ACTION,
  DELETE_EVENT_ACTION,
  registerCalendarActions,
  RESPOND_EVENT_ACTION,
  UPDATE_EVENT_ACTION,
} from "./actions.js";
import type * as CalendarApiModule from "./calendarApi.js";
import { CALENDAR_API_DISABLED_MESSAGE, EVENT_PERMISSION_MESSAGE } from "./calendarApi.js";

const mocks = vi.hoisted(() => ({
  insertEvent: vi.fn<typeof CalendarApiModule.insertEvent>(),
  patchEvent: vi.fn<typeof CalendarApiModule.patchEvent>(),
  deleteEvent: vi.fn<typeof CalendarApiModule.deleteEvent>(),
  respondToEvent: vi.fn<typeof CalendarApiModule.respondToEvent>(),
}));

vi.mock("./calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  insertEvent: mocks.insertEvent,
  patchEvent: mocks.patchEvent,
  deleteEvent: mocks.deleteEvent,
  respondToEvent: mocks.respondToEvent,
}));

const CTX: TurnContext = { requesterId: "U1", conversation: "dm", callId: "call-1" };
const LINK = "https://calendar.google.com/event?eid=abc";
const TIMES = { start: { date: "2026-10-23" }, end: { date: "2026-10-24" } };
const FORBIDDEN = "You don't have permission to change this event, so nothing was changed.";
const FAILED = "Google Calendar could not make this change, so nothing was changed.";

type Executor = Parameters<ClackSdk["connections"]["registerAction"]>[1];

describe("calendar actions", () => {
  let sdk: { connections: ReturnType<typeof createFakeConnections>; t: ClackSdk["t"] };

  function executor(key: string): Executor {
    const found = sdk.connections.registerAction.mock.calls.find(([name]) => name === key);
    if (found === undefined) throw new Error(`no executor for ${key}`);
    return found[1];
  }

  beforeEach(() => {
    vi.resetAllMocks();
    const clack = createTestClackSdk("google", "/tmp/google-calendar-actions-test").sdk;
    clack.registerDictionary(GOOGLE_DICTIONARY);
    sdk = { connections: createFakeConnections(), t: clack.t };
    registerCalendarActions(sdk);
  });

  it("registers one executor per key", () => {
    expect(sdk.connections.registerAction.mock.calls.map(([key]) => key)).toEqual([
      CREATE_EVENT_ACTION,
      UPDATE_EVENT_ACTION,
      RESPOND_EVENT_ACTION,
      DELETE_EVENT_ACTION,
    ]);
  });

  describe("calendar.create", () => {
    const payload = {
      calendar: "primary",
      input: { summary: "Sync", ...TIMES, attendees: [{ email: "a@x.com" }] },
      sendUpdates: "all",
    };

    it("inserts the event and links it", async () => {
      mocks.insertEvent.mockResolvedValue({
        ok: true,
        value: { id: "evt1", summary: "Sync <1>", htmlLink: LINK },
      });
      const result = await executor(CREATE_EVENT_ACTION)(payload, CTX, undefined);
      expect(mocks.insertEvent).toHaveBeenCalledWith(sdk, CTX, "primary", payload.input, "all");
      expect(result).toEqual({
        ok: true,
        text: `Created the calendar event <${LINK}|Sync &lt;1&gt;>. Guests were notified.`,
      });
    });

    it("reports guests not notified without attendees", async () => {
      mocks.insertEvent.mockResolvedValue({ ok: true, value: { summary: "Sync" } });
      const result = await executor(CREATE_EVENT_ACTION)(
        { ...payload, input: { summary: "Sync", ...TIMES } },
        CTX,
        undefined,
      );
      expect(result).toEqual({
        ok: true,
        text: "Created the calendar event Sync. Guests were not notified.",
      });
    });

    it("answers a 403 with the forbidden text", async () => {
      mocks.insertEvent.mockResolvedValue({ ok: false, error: EVENT_PERMISSION_MESSAGE });
      expect(await executor(CREATE_EVENT_ACTION)(payload, CTX, undefined)).toEqual({
        ok: false,
        text: FORBIDDEN,
      });
    });

    it("answers any other failure without the API error", async () => {
      mocks.insertEvent.mockResolvedValue({ ok: false, error: CALENDAR_API_DISABLED_MESSAGE });
      expect(await executor(CREATE_EVENT_ACTION)(payload, CTX, undefined)).toEqual({
        ok: false,
        text: FAILED,
      });
    });

    it("refuses a malformed payload without calling Google", async () => {
      expect(await executor(CREATE_EVENT_ACTION)({ calendar: 3 }, CTX, undefined)).toEqual({
        ok: false,
        text: FAILED,
      });
      expect(mocks.insertEvent).not.toHaveBeenCalled();
    });
  });

  describe("calendar.update", () => {
    const payload = {
      calendar: "team@x.com",
      eventId: "evt1",
      patch: { summary: "Weekly" },
      sendUpdates: "all",
    };

    it("patches the event and links it", async () => {
      mocks.patchEvent.mockResolvedValue({
        ok: true,
        value: { summary: "Weekly", htmlLink: LINK, attendees: [{ email: "a@x.com" }] },
      });
      const result = await executor(UPDATE_EVENT_ACTION)(payload, CTX, undefined);
      expect(mocks.patchEvent).toHaveBeenCalledWith(
        sdk,
        CTX,
        "team@x.com",
        "evt1",
        { summary: "Weekly" },
        "all",
      );
      expect(result).toEqual({
        ok: true,
        text: `Changed the calendar event <${LINK}|Weekly>. Guests were notified.`,
      });
    });

    it("answers a 403 with the forbidden text", async () => {
      mocks.patchEvent.mockResolvedValue({ ok: false, error: EVENT_PERMISSION_MESSAGE });
      expect(await executor(UPDATE_EVENT_ACTION)(payload, CTX, undefined)).toEqual({
        ok: false,
        text: FORBIDDEN,
      });
    });

    it("refuses a malformed payload without calling Google", async () => {
      expect(
        await executor(UPDATE_EVENT_ACTION)({ ...payload, sendUpdates: "some" }, CTX, undefined),
      ).toEqual({ ok: false, text: FAILED });
      expect(mocks.patchEvent).not.toHaveBeenCalled();
    });
  });

  describe("calendar.delete", () => {
    const payload = { calendar: "primary", eventId: "evt1", sendUpdates: "none", title: "Sync" };

    it("deletes the event and names it", async () => {
      mocks.deleteEvent.mockResolvedValue({ ok: true, value: undefined });
      const result = await executor(DELETE_EVENT_ACTION)(payload, CTX, undefined);
      expect(mocks.deleteEvent).toHaveBeenCalledWith(sdk, CTX, "primary", "evt1", "none");
      expect(result).toEqual({
        ok: true,
        text: "Deleted the calendar event Sync. Guests were not notified.",
      });
    });

    it("answers a 403 with the forbidden text", async () => {
      mocks.deleteEvent.mockResolvedValue({ ok: false, error: EVENT_PERMISSION_MESSAGE });
      expect(await executor(DELETE_EVENT_ACTION)(payload, CTX, undefined)).toEqual({
        ok: false,
        text: FORBIDDEN,
      });
    });

    it("refuses a malformed payload without calling Google", async () => {
      expect(await executor(DELETE_EVENT_ACTION)(null, CTX, undefined)).toEqual({
        ok: false,
        text: FAILED,
      });
      expect(mocks.deleteEvent).not.toHaveBeenCalled();
    });
  });

  describe("calendar.respond", () => {
    const payload = {
      calendar: "primary",
      eventId: "evt1",
      email: "me@x.com",
      comment: "Running late",
      sendUpdates: "all",
    };

    it.each([
      ["accepted", `Accepted <${LINK}|Sync &lt;1&gt;>.`],
      ["tentative", `Answered maybe to <${LINK}|Sync &lt;1&gt;>.`],
      ["declined", `Declined <${LINK}|Sync &lt;1&gt;>.`],
    ] as const)("records %s and names the event", async (choice, text) => {
      mocks.respondToEvent.mockResolvedValue({
        ok: true,
        value: { summary: "Sync <1>", htmlLink: LINK },
      });
      const result = await executor(RESPOND_EVENT_ACTION)(payload, CTX, choice);
      expect(mocks.respondToEvent).toHaveBeenCalledWith(
        sdk,
        CTX,
        "primary",
        "evt1",
        { email: "me@x.com", responseStatus: choice, comment: "Running late" },
        "all",
      );
      expect(result).toEqual({ ok: true, text: `${text} The organizer was notified.` });
    });

    it("says the organizer was not notified when updates were off", async () => {
      mocks.respondToEvent.mockResolvedValue({ ok: true, value: { summary: "Sync" } });
      const result = await executor(RESPOND_EVENT_ACTION)(
        { ...payload, sendUpdates: "none" },
        CTX,
        "declined",
      );
      expect(mocks.respondToEvent).toHaveBeenCalledWith(
        sdk,
        CTX,
        "primary",
        "evt1",
        { email: "me@x.com", responseStatus: "declined", comment: "Running late" },
        "none",
      );
      expect(result).toEqual({
        ok: true,
        text: "Declined Sync. Clack did not ask Google to notify the organizer.",
      });
    });

    it.each([undefined, "confirm", "needsAction"])(
      "refuses the choice %s without calling Google",
      async (choice) => {
        expect(await executor(RESPOND_EVENT_ACTION)(payload, CTX, choice)).toEqual({
          ok: false,
          text: FAILED,
        });
        expect(mocks.respondToEvent).not.toHaveBeenCalled();
      },
    );

    it("answers a 403 with the forbidden text", async () => {
      mocks.respondToEvent.mockResolvedValue({ ok: false, error: EVENT_PERMISSION_MESSAGE });
      expect(await executor(RESPOND_EVENT_ACTION)(payload, CTX, "accepted")).toEqual({
        ok: false,
        text: FORBIDDEN,
      });
    });

    it("refuses a malformed payload without calling Google", async () => {
      expect(
        await executor(RESPOND_EVENT_ACTION)({ ...payload, email: 42 }, CTX, "accepted"),
      ).toEqual({ ok: false, text: FAILED });
      expect(mocks.respondToEvent).not.toHaveBeenCalled();
    });
  });
});
