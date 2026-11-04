import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { createTestClackSdk, parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { GOOGLE_DICTIONARY } from "../../i18n.js";
import { createFakeConnections } from "../../testHelpers.connections.js";
import type * as ActionSummaryModule from "../actionSummary.js";
import type * as CalendarApiModule from "../calendarApi.js";
import { NO_ACCESS_MESSAGE } from "../../googleApi.js";
import { createRespondToEventTool } from "./respondToEvent.js";

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn<typeof CalendarApiModule.getEvent>(),
  respondToEvent: vi.fn<typeof CalendarApiModule.respondToEvent>(),
  respondEventSummary: vi.fn<typeof ActionSummaryModule.respondEventSummary>(),
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  getEvent: mocks.getEvent,
  respondToEvent: mocks.respondToEvent,
}));
vi.mock("../actionSummary.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ActionSummaryModule>()),
  respondEventSummary: mocks.respondEventSummary,
}));

const CTX = { sentinel: "turn-context" };
const SUMMARY = "*Respond to this invitation?*";
const START = { dateTime: "2026-10-23T09:00:00-04:00" };
const END = { dateTime: "2026-10-23T10:00:00-04:00" };
const GUESTS = [
  { email: "boss@x.com", organizer: true },
  { email: "me@x.com", self: true },
];
const OCCURRENCE = {
  id: "evt1_20261023",
  summary: "Weekly",
  start: START,
  end: END,
  recurringEventId: "evt1",
  attendees: GUESTS,
};
const SERIES = {
  id: "evt1",
  summary: "Weekly series",
  start: { dateTime: "2026-10-02T09:00:00-04:00" },
  end: { dateTime: "2026-10-02T10:00:00-04:00" },
  attendees: GUESTS,
};
const PENDING_NOTE =
  "Nothing has been written yet. The requester sees Accept / Maybe / Decline buttons with these details, and their response is recorded only when they click one. Tell them to pick a response; do not say it is done.";
const CHOICES = [
  { id: "accepted", label: "Accept" },
  { id: "tentative", label: "Maybe" },
  { id: "declined", label: "Decline" },
];

type Tool = ReturnType<typeof createRespondToEventTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    eventId: "evt1_20261023",
    calendar: undefined,
    response: undefined,
    comment: undefined,
    series: undefined,
    notify: undefined,
    ...overrides,
  };
}

describe("respond_to_event", () => {
  let sdk: { connections: ReturnType<typeof createFakeConnections>; t: ClackSdk["t"] };
  let tool: Tool;

  beforeEach(() => {
    vi.resetAllMocks();
    const clack = createTestClackSdk("google", "/tmp/google-respond-event-test").sdk;
    clack.registerDictionary(GOOGLE_DICTIONARY);
    sdk = { connections: createFakeConnections(), t: clack.t };
    tool = createRespondToEventTool(sdk);
    mocks.getEvent.mockResolvedValue({ ok: true, value: OCCURRENCE });
    mocks.respondEventSummary.mockReturnValue(SUMMARY);
    sdk.connections.stageAction.mockResolvedValue({ ok: true });
  });

  it("stages an answer for one occurrence, notifying the organizer, with no choice highlighted", async () => {
    const result = await tool.handler(args(), CTX);
    expect(mocks.getEvent).toHaveBeenCalledTimes(1);
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "primary", "evt1_20261023");
    expect(mocks.respondEventSummary).toHaveBeenCalledWith(sdk.t, {
      title: "Weekly",
      start: START,
      end: END,
      series: false,
      comment: undefined,
      notify: true,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.respond",
      payload: {
        calendar: "primary",
        eventId: "evt1_20261023",
        email: "me@x.com",
        sendUpdates: "all",
      },
      summary: SUMMARY,
      choices: CHOICES,
    });
    expect(mocks.respondToEvent).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({ pending: true, note: PENDING_NOTE });
  });

  it("stages an answer for the whole series, fetching the series event", async () => {
    mocks.getEvent.mockImplementation(async (_sdk, _ctx, _calendar, eventId) =>
      eventId === "evt1" ? { ok: true, value: SERIES } : { ok: true, value: OCCURRENCE },
    );
    await tool.handler(
      args({ calendar: "team@x.com", series: true, comment: "See you", notify: false }),
      CTX,
    );
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "team@x.com", "evt1_20261023");
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "team@x.com", "evt1");
    expect(mocks.respondEventSummary).toHaveBeenCalledWith(sdk.t, {
      title: "Weekly series",
      start: SERIES.start,
      end: SERIES.end,
      series: true,
      comment: "See you",
      notify: false,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.respond",
      payload: {
        calendar: "team@x.com",
        eventId: "evt1",
        email: "me@x.com",
        comment: "See you",
        sendUpdates: "none",
      },
      summary: SUMMARY,
      choices: CHOICES,
    });
  });

  it("highlights the response the user asked for", async () => {
    await tool.handler(args({ response: "tentative" }), CTX);
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(
      CTX,
      expect.objectContaining({
        choices: [
          { id: "accepted", label: "Accept" },
          { id: "tentative", label: "Maybe", highlighted: true },
          { id: "declined", label: "Decline" },
        ],
      }),
    );
  });

  it("refuses a series answer for an event outside a series", async () => {
    mocks.getEvent.mockResolvedValue({ ok: true, value: SERIES });
    const result = await tool.handler(args({ eventId: "evt1", series: true }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "This event is not part of a recurring series, so there is no series to respond to.",
    });
    expect(mocks.getEvent).toHaveBeenCalledTimes(1);
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("returns a failed series read to Claude and stages nothing", async () => {
    mocks.getEvent.mockImplementation(async (_sdk, _ctx, _calendar, eventId) =>
      eventId === "evt1"
        ? { ok: false, error: NO_ACCESS_MESSAGE }
        : { ok: true, value: OCCURRENCE },
    );
    const result = await tool.handler(args({ series: true }), CTX);
    expect(mocks.getEvent).toHaveBeenNthCalledWith(2, sdk, CTX, "primary", "evt1");
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("refuses an event the requester is not a guest of", async () => {
    mocks.getEvent.mockResolvedValue({
      ok: true,
      value: { ...OCCURRENCE, attendees: [{ email: "boss@x.com", organizer: true }] },
    });
    const result = await tool.handler(args(), CTX);
    expect(parseToolResult(result)).toEqual({
      error: "The requester is not a guest of this event, so there is no invitation to respond to.",
    });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("refuses an event the requester organizes", async () => {
    mocks.getEvent.mockResolvedValue({
      ok: true,
      value: { ...OCCURRENCE, attendees: [{ email: "me@x.com", self: true, organizer: true }] },
    });
    const result = await tool.handler(args(), CTX);
    expect(parseToolResult(result)).toEqual({
      error:
        "The requester is the organizer of this event; organizers do not respond to their own invitations.",
    });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("refuses an event whose organizer is the requester", async () => {
    mocks.getEvent.mockResolvedValue({
      ok: true,
      value: { ...OCCURRENCE, organizer: { email: "me@x.com", self: true } },
    });
    const result = await tool.handler(args(), CTX);
    expect(parseToolResult(result)).toEqual({
      error:
        "The requester is the organizer of this event; organizers do not respond to their own invitations.",
    });
  });

  it("refuses an event the requester organizes even with no attendee list", async () => {
    mocks.getEvent.mockResolvedValue({
      ok: true,
      value: { ...OCCURRENCE, attendees: undefined, organizer: { email: "me@x.com", self: true } },
    });
    const result = await tool.handler(args(), CTX);
    expect(parseToolResult(result)).toEqual({
      error:
        "The requester is the organizer of this event; organizers do not respond to their own invitations.",
    });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("returns a failed read to Claude and stages nothing", async () => {
    mocks.getEvent.mockResolvedValue({ ok: false, error: NO_ACCESS_MESSAGE });
    const result = await tool.handler(args(), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("returns a refused staging to Claude", async () => {
    sdk.connections.stageAction.mockResolvedValue({ ok: false, error: "No requester." });
    const result = await tool.handler(args(), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "No requester." });
  });
});
