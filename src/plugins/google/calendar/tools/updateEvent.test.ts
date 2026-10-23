import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as AttendeesModule from "../attendees.js";
import type * as CalendarApiModule from "../calendarApi.js";
import { EVENT_PERMISSION_MESSAGE } from "../calendarApi.js";
import type * as EventInputModule from "../eventInput.js";
import type * as EventViewModule from "../eventView.js";
import { createUpdateEventTool } from "./updateEvent.js";

const mocks = vi.hoisted(() => ({
  resolveAttendees: vi.fn<typeof AttendeesModule.resolveAttendees>(),
  patchEvent: vi.fn<typeof CalendarApiModule.patchEvent>(),
  toEventTimes: vi.fn<typeof EventInputModule.toEventTimes>(),
  sendUpdatesFor: vi.fn<typeof EventInputModule.sendUpdatesFor>(),
  toEventView: vi.fn<typeof EventViewModule.toEventView>(),
}));

vi.mock("../attendees.js", () => ({ resolveAttendees: mocks.resolveAttendees }));
vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  patchEvent: mocks.patchEvent,
}));
vi.mock("../eventInput.js", () => ({
  toEventTimes: mocks.toEventTimes,
  sendUpdatesFor: mocks.sendUpdatesFor,
}));
vi.mock("../eventView.js", async (importOriginal) => ({
  ...(await importOriginal<typeof EventViewModule>()),
  toEventView: mocks.toEventView,
}));

const CTX = { sentinel: "turn-context" };
const TIMES = {
  start: { dateTime: "2026-10-23T09:00:00-04:00" },
  end: { dateTime: "2026-10-23T10:00:00-04:00" },
};
const EVENT = { id: "evt1", summary: "Sync" };
const VIEW = { id: "evt1", title: "Sync", allDay: false, attendees: [] };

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
  let sdk: Pick<ClackSdk, "connections" | "getSlackClient">;
  let tool: Tool;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = {
      connections: { fetch: vi.fn<ClackSdk["connections"]["fetch"]>() },
      getSlackClient: vi.fn<ClackSdk["getSlackClient"]>(() => null),
    };
    tool = createUpdateEventTool(sdk);
    mocks.toEventTimes.mockReturnValue({ ok: true, value: TIMES });
    mocks.sendUpdatesFor.mockImplementation((notify) => (notify === true ? "all" : "none"));
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: [] });
    mocks.patchEvent.mockResolvedValue({ ok: true, value: EVENT });
    mocks.toEventView.mockReturnValue(VIEW);
  });

  it("sends only the given fields to the primary calendar without notifying", async () => {
    const result = await tool.handler(args({ title: "Sync" }), CTX);
    expect(mocks.sendUpdatesFor).toHaveBeenCalledWith(undefined);
    expect(mocks.patchEvent).toHaveBeenCalledWith(
      sdk,
      CTX,
      "primary",
      "evt1",
      { summary: "Sync" },
      "none",
    );
    expect(mocks.toEventTimes).not.toHaveBeenCalled();
    expect(mocks.resolveAttendees).not.toHaveBeenCalled();
    expect(mocks.toEventView).toHaveBeenCalledWith(EVENT);
    expect(parseToolResult(result)).toEqual({ event: VIEW, guestsNotified: false });
  });

  it("sends times, details and the replacing attendee list, notifying when asked", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: ["a@x.com"] });
    mocks.patchEvent.mockResolvedValue({
      ok: true,
      value: { ...EVENT, attendees: [{ email: "a@x.com" }] },
    });
    const result = await tool.handler(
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
    expect(mocks.patchEvent).toHaveBeenCalledWith(
      sdk,
      CTX,
      "team@x.com",
      "evt1",
      {
        ...TIMES,
        description: "Agenda",
        location: "Room 1",
        attendees: [{ email: "a@x.com" }],
      },
      "all",
    );
    expect(parseToolResult(result)).toEqual({ event: VIEW, guestsNotified: true });
  });

  it("reports no guests notified when the patched event has no attendees", async () => {
    const result = await tool.handler(args({ title: "Sync", notify: true }), CTX);
    expect(mocks.patchEvent).toHaveBeenCalledWith(
      sdk,
      CTX,
      "primary",
      "evt1",
      { summary: "Sync" },
      "all",
    );
    expect(parseToolResult(result)).toEqual({ event: VIEW, guestsNotified: false });
  });

  it("clears the attendee list when given an empty one", async () => {
    await tool.handler(args({ attendees: [] }), CTX);
    expect(mocks.patchEvent).toHaveBeenCalledWith(
      sdk,
      CTX,
      "primary",
      "evt1",
      { attendees: [] },
      "none",
    );
  });

  it("refuses start without end before any Google call", async () => {
    const result = await tool.handler(args({ start: "2026-10-23" }), CTX);
    expect(parseToolResult(result)).toEqual({ error: "Give start and end together." });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
  });

  it("refuses end without start before any Google call", async () => {
    const result = await tool.handler(args({ end: "2026-10-23" }), CTX);
    expect(parseToolResult(result)).toEqual({ error: "Give start and end together." });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
  });

  it("refuses a call that changes nothing before any Google call", async () => {
    const result = await tool.handler(args({ notify: true }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Nothing to change." });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
  });

  it("refuses invalid times before any Google call", async () => {
    mocks.toEventTimes.mockReturnValue({ ok: false, error: "end must be after start." });
    const result = await tool.handler(args({ start: "b", end: "a" }), CTX);
    expect(parseToolResult(result)).toEqual({ error: "end must be after start." });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
  });

  it("refuses unresolved attendees before any Google call", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: false, unresolved: ["bob"] });
    const result = await tool.handler(args({ attendees: ["bob"] }), CTX);
    expect(parseToolResult(result)).toEqual({
      error: "Couldn't find an email for: bob. Ask for their email address.",
    });
    expect(mocks.patchEvent).not.toHaveBeenCalled();
  });

  it("passes the permission error through", async () => {
    mocks.patchEvent.mockResolvedValue({ ok: false, error: EVENT_PERMISSION_MESSAGE });
    const result = await tool.handler(args({ title: "Sync" }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: EVENT_PERMISSION_MESSAGE });
  });
});
