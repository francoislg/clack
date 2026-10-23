import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as AttendeesModule from "../attendees.js";
import type * as CalendarApiModule from "../calendarApi.js";
import type * as EventInputModule from "../eventInput.js";
import type * as EventViewModule from "../eventView.js";
import { createCreateEventTool } from "./createEvent.js";

const mocks = vi.hoisted(() => ({
  resolveAttendees: vi.fn<typeof AttendeesModule.resolveAttendees>(),
  insertEvent: vi.fn<typeof CalendarApiModule.insertEvent>(),
  toEventTimes: vi.fn<typeof EventInputModule.toEventTimes>(),
  sendUpdatesFor: vi.fn<typeof EventInputModule.sendUpdatesFor>(),
  toEventView: vi.fn<typeof EventViewModule.toEventView>(),
}));

vi.mock("../attendees.js", () => ({ resolveAttendees: mocks.resolveAttendees }));
vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  insertEvent: mocks.insertEvent,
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
const TIMES = { start: { date: "2026-10-23" }, end: { date: "2026-10-24" } };
const EVENT = { id: "evt1", summary: "Sync" };
const VIEW = { id: "evt1", title: "Sync", allDay: true, attendees: [] };

type Tool = ReturnType<typeof createCreateEventTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    title: "Sync",
    start: "2026-10-23",
    end: "2026-10-24",
    description: undefined,
    location: undefined,
    attendees: undefined,
    calendar: undefined,
    notify: undefined,
    ...overrides,
  };
}

describe("create_event", () => {
  let sdk: Pick<ClackSdk, "connections" | "getSlackClient">;
  let tool: Tool;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = {
      connections: { fetch: vi.fn<ClackSdk["connections"]["fetch"]>() },
      getSlackClient: vi.fn<ClackSdk["getSlackClient"]>(() => null),
    };
    tool = createCreateEventTool(sdk);
    mocks.toEventTimes.mockReturnValue({ ok: true, value: TIMES });
    mocks.sendUpdatesFor.mockImplementation((notify) => (notify === true ? "all" : "none"));
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: [] });
    mocks.insertEvent.mockResolvedValue({ ok: true, value: EVENT });
    mocks.toEventView.mockReturnValue(VIEW);
  });

  it("inserts on the primary calendar without notifying by default", async () => {
    const result = await tool.handler(args(), CTX);
    expect(mocks.toEventTimes).toHaveBeenCalledWith("2026-10-23", "2026-10-24");
    expect(mocks.resolveAttendees).toHaveBeenCalledWith(sdk, []);
    expect(mocks.sendUpdatesFor).toHaveBeenCalledWith(undefined);
    expect(mocks.insertEvent).toHaveBeenCalledWith(
      sdk,
      CTX,
      "primary",
      { summary: "Sync", ...TIMES },
      "none",
    );
    expect(mocks.toEventView).toHaveBeenCalledWith(EVENT);
    expect(parseToolResult(result)).toEqual({ event: VIEW, guestsNotified: false });
  });

  it("forwards attendee emails, details and calendar, and notifies when asked", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: ["a@x.com", "b@x.com"] });
    const result = await tool.handler(
      args({
        attendees: ["a@x.com", "<@U123>"],
        description: "Agenda",
        location: "Room 1",
        calendar: "team@x.com",
        notify: true,
      }),
      CTX,
    );
    expect(mocks.resolveAttendees).toHaveBeenCalledWith(sdk, ["a@x.com", "<@U123>"]);
    expect(mocks.insertEvent).toHaveBeenCalledWith(
      sdk,
      CTX,
      "team@x.com",
      {
        summary: "Sync",
        description: "Agenda",
        location: "Room 1",
        ...TIMES,
        attendees: [{ email: "a@x.com" }, { email: "b@x.com" }],
      },
      "all",
    );
    expect(parseToolResult(result)).toEqual({ event: VIEW, guestsNotified: true });
  });

  it("reports no guests notified when notify is set without attendees", async () => {
    const result = await tool.handler(args({ notify: true }), CTX);
    expect(mocks.insertEvent).toHaveBeenCalledWith(sdk, CTX, "primary", expect.anything(), "all");
    expect(parseToolResult(result)).toEqual({ event: VIEW, guestsNotified: false });
  });

  it("refuses invalid times before any Google call", async () => {
    mocks.toEventTimes.mockReturnValue({ ok: false, error: "end must be after start." });
    const result = await tool.handler(args(), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "end must be after start." });
    expect(mocks.resolveAttendees).not.toHaveBeenCalled();
    expect(mocks.insertEvent).not.toHaveBeenCalled();
  });

  it("refuses unresolved attendees before any Google call", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: false, unresolved: ["bob", "<@U9>"] });
    const result = await tool.handler(args({ attendees: ["bob", "<@U9>"] }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Couldn't find an email for: bob, <@U9>. Ask for their email address.",
    });
    expect(mocks.insertEvent).not.toHaveBeenCalled();
  });

  it("passes a Google error through", async () => {
    mocks.insertEvent.mockResolvedValue({ ok: false, error: "Google returned an error." });
    const result = await tool.handler(args(), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Google returned an error." });
  });
});
