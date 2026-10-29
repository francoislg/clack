import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { createTestClackSdk, parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { GOOGLE_DICTIONARY } from "../../i18n.js";
import { createFakeConnections } from "../../testHelpers.connections.js";
import type * as ActionSummaryModule from "../actionSummary.js";
import type * as AttendeesModule from "../attendees.js";
import type * as CalendarApiModule from "../calendarApi.js";
import { NO_ACCESS_MESSAGE } from "../../googleApi.js";
import type * as EventInputModule from "../eventInput.js";
import { createUpdateEventTool } from "./updateEvent.js";

const mocks = vi.hoisted(() => ({
  resolveAttendees: vi.fn<typeof AttendeesModule.resolveAttendees>(),
  getEvent: vi.fn<typeof CalendarApiModule.getEvent>(),
  patchEvent: vi.fn<typeof CalendarApiModule.patchEvent>(),
  toEventTimes: vi.fn<typeof EventInputModule.toEventTimes>(),
  sendUpdatesFor: vi.fn<typeof EventInputModule.sendUpdatesFor>(),
  updateEventSummary: vi.fn<typeof ActionSummaryModule.updateEventSummary>(),
}));

vi.mock("../attendees.js", () => ({ resolveAttendees: mocks.resolveAttendees }));
vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  getEvent: mocks.getEvent,
  patchEvent: mocks.patchEvent,
}));
vi.mock("../eventInput.js", () => ({
  toEventTimes: mocks.toEventTimes,
  sendUpdatesFor: mocks.sendUpdatesFor,
}));
vi.mock("../actionSummary.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ActionSummaryModule>()),
  updateEventSummary: mocks.updateEventSummary,
}));

const CTX = { sentinel: "turn-context" };
const DOMAIN = "x.com";
const SUMMARY = "*Change this calendar event?*";
const TIMES = {
  start: { dateTime: "2026-10-23T09:00:00-04:00" },
  end: { dateTime: "2026-10-23T10:00:00-04:00" },
};
const CURRENT = { id: "evt1", summary: "Sync", attendees: [{ email: "old@x.com" }] };
const PENDING_NOTE =
  "Nothing has been written yet. The requester sees a Confirm/Cancel prompt with these details, and the event is changed only if they click Confirm. Tell them to confirm; do not say it is done.";

type Tool = ReturnType<typeof createUpdateEventTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    eventId: "evt1",
    calendar: undefined,
    title: undefined,
    start: undefined,
    end: undefined,
    description: undefined,
    location: undefined,
    attendees: undefined,
    notify: undefined,
    ...overrides,
  };
}

describe("update_event", () => {
  let sdk: {
    connections: ReturnType<typeof createFakeConnections>;
    getSlackClient: ClackSdk["getSlackClient"];
    t: ClackSdk["t"];
  };
  let tool: Tool;

  beforeEach(() => {
    vi.resetAllMocks();
    const clack = createTestClackSdk("google", "/tmp/google-update-event-test").sdk;
    clack.registerDictionary(GOOGLE_DICTIONARY);
    sdk = {
      connections: createFakeConnections(),
      getSlackClient: vi.fn<ClackSdk["getSlackClient"]>(() => null),
      t: clack.t,
    };
    tool = createUpdateEventTool(sdk, DOMAIN);
    mocks.toEventTimes.mockReturnValue({ ok: true, value: TIMES });
    mocks.sendUpdatesFor.mockImplementation((notify) => (notify === true ? "all" : "none"));
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: [] });
    mocks.getEvent.mockResolvedValue({ ok: true, value: CURRENT });
    mocks.updateEventSummary.mockReturnValue(SUMMARY);
    sdk.connections.stageAction.mockResolvedValue({ ok: true });
  });

  it("reads the event and stages only the given fields without notifying", async () => {
    const result = await tool.handler(args({ title: "Weekly sync" }), CTX);
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "primary", "evt1");
    expect(mocks.sendUpdatesFor).toHaveBeenCalledWith(undefined);
    expect(mocks.toEventTimes).not.toHaveBeenCalled();
    expect(mocks.resolveAttendees).not.toHaveBeenCalled();
    const patch = { summary: "Weekly sync" };
    expect(mocks.updateEventSummary).toHaveBeenCalledWith(sdk.t, DOMAIN, {
      calendar: "primary",
      current: CURRENT,
      patch,
      notify: false,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.update",
      payload: { calendar: "primary", eventId: "evt1", patch, sendUpdates: "none" },
      summary: SUMMARY,
    });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({ pending: true, note: PENDING_NOTE });
  });

  it("stages times, details and the replacing attendee list, notifying when asked", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: ["a@y.com"] });
    await tool.handler(
      args({
        calendar: "team@x.com",
        start: "2026-10-23T09:00:00-04:00",
        end: "2026-10-23T10:00:00-04:00",
        description: "Agenda",
        location: "Room 1",
        attendees: ["<@U123>"],
        notify: true,
      }),
      CTX,
    );
    expect(mocks.toEventTimes).toHaveBeenCalledWith(
      "2026-10-23T09:00:00-04:00",
      "2026-10-23T10:00:00-04:00",
    );
    expect(mocks.resolveAttendees).toHaveBeenCalledWith(sdk, ["<@U123>"]);
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "team@x.com", "evt1");
    const patch = {
      ...TIMES,
      description: "Agenda",
      location: "Room 1",
      attendees: [{ email: "a@y.com" }],
    };
    expect(mocks.updateEventSummary).toHaveBeenCalledWith(sdk.t, DOMAIN, {
      calendar: "team@x.com",
      current: CURRENT,
      patch,
      notify: true,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.update",
      payload: { calendar: "team@x.com", eventId: "evt1", patch, sendUpdates: "all" },
      summary: SUMMARY,
    });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
  });

  it("stages an empty attendee list to clear it", async () => {
    await tool.handler(args({ attendees: [] }), CTX);
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(
      CTX,
      expect.objectContaining({
        payload: {
          calendar: "primary",
          eventId: "evt1",
          patch: { attendees: [] },
          sendUpdates: "none",
        },
      }),
    );
  });

  it("refuses start without end before any Google call", async () => {
    const result = await tool.handler(args({ start: "2026-10-23" }), CTX);
    expect(parseToolResult(result)).toEqual({ error: "Give start and end together." });
    expect(mocks.getEvent).not.toHaveBeenCalled();
  });

  it("refuses end without start before any Google call", async () => {
    const result = await tool.handler(args({ end: "2026-10-23" }), CTX);
    expect(parseToolResult(result)).toEqual({ error: "Give start and end together." });
    expect(mocks.getEvent).not.toHaveBeenCalled();
  });

  it("refuses a call that changes nothing before any Google call", async () => {
    const result = await tool.handler(args({ notify: true }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Nothing to change." });
    expect(mocks.getEvent).not.toHaveBeenCalled();
  });

  it("refuses invalid times before any Google call", async () => {
    mocks.toEventTimes.mockReturnValue({ ok: false, error: "end must be after start." });
    const result = await tool.handler(args({ start: "b", end: "a" }), CTX);
    expect(parseToolResult(result)).toEqual({ error: "end must be after start." });
    expect(mocks.getEvent).not.toHaveBeenCalled();
  });

  it("refuses unresolved attendees before any Google call", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: false, unresolved: ["bob"] });
    const result = await tool.handler(args({ attendees: ["bob"] }), CTX);
    expect(parseToolResult(result)).toEqual({
      error: "Couldn't find an email for: bob. Ask for their email address.",
    });
    expect(mocks.getEvent).not.toHaveBeenCalled();
  });

  it("returns a failed read to Claude and stages nothing", async () => {
    mocks.getEvent.mockResolvedValue({ ok: false, error: NO_ACCESS_MESSAGE });
    const result = await tool.handler(args({ title: "Sync" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("returns a refused staging to Claude", async () => {
    sdk.connections.stageAction.mockResolvedValue({ ok: false, error: "No requester." });
    const result = await tool.handler(args({ title: "Sync" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "No requester." });
  });
});
