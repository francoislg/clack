import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { createTestClackSdk, parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { GOOGLE_DICTIONARY } from "../../i18n.js";
import { createFakeConnections } from "../../testHelpers.connections.js";
import type * as ActionSummaryModule from "../actionSummary.js";
import type * as AttendeesModule from "../attendees.js";
import type * as CalendarApiModule from "../calendarApi.js";
import type * as EventInputModule from "../eventInput.js";
import { createCreateEventTool } from "./createEvent.js";

const mocks = vi.hoisted(() => ({
  resolveAttendees: vi.fn<typeof AttendeesModule.resolveAttendees>(),
  insertEvent: vi.fn<typeof CalendarApiModule.insertEvent>(),
  toEventTimes: vi.fn<typeof EventInputModule.toEventTimes>(),
  sendUpdatesFor: vi.fn<typeof EventInputModule.sendUpdatesFor>(),
  createEventSummary: vi.fn<typeof ActionSummaryModule.createEventSummary>(),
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
vi.mock("../actionSummary.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ActionSummaryModule>()),
  createEventSummary: mocks.createEventSummary,
}));

const CTX = { sentinel: "turn-context" };
const DOMAIN = "x.com";
const SUMMARY = "*Create this calendar event?*";
const TIMES = { start: { date: "2026-10-23" }, end: { date: "2026-10-24" } };
const PENDING_NOTE =
  "Nothing has been written yet. The requester sees a Confirm/Cancel prompt with these details, and the event is created only if they click Confirm. Tell them to confirm; do not say it is done.";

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
  let sdk: {
    connections: ReturnType<typeof createFakeConnections>;
    getSlackClient: ClackSdk["getSlackClient"];
    t: ClackSdk["t"];
  };
  let tool: Tool;

  beforeEach(() => {
    vi.resetAllMocks();
    const clack = createTestClackSdk("google", "/tmp/google-create-event-test").sdk;
    clack.registerDictionary(GOOGLE_DICTIONARY);
    sdk = {
      connections: createFakeConnections(),
      getSlackClient: vi.fn<ClackSdk["getSlackClient"]>(() => null),
      t: clack.t,
    };
    tool = createCreateEventTool(sdk, DOMAIN);
    mocks.toEventTimes.mockReturnValue({ ok: true, value: TIMES });
    mocks.sendUpdatesFor.mockImplementation((notify) => (notify === true ? "all" : "none"));
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: [] });
    mocks.createEventSummary.mockReturnValue(SUMMARY);
    sdk.connections.stageAction.mockResolvedValue({ ok: true });
  });

  it("stages a create on the primary calendar without notifying by default", async () => {
    const result = await tool.handler(args(), CTX);
    expect(mocks.toEventTimes).toHaveBeenCalledWith("2026-10-23", "2026-10-24");
    expect(mocks.resolveAttendees).toHaveBeenCalledWith(sdk, []);
    expect(mocks.sendUpdatesFor).toHaveBeenCalledWith(undefined);
    const input = { summary: "Sync", ...TIMES };
    expect(mocks.createEventSummary).toHaveBeenCalledWith(sdk.t, DOMAIN, {
      calendar: "primary",
      input,
      notify: false,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.create",
      payload: { calendar: "primary", input, sendUpdates: "none" },
      summary: SUMMARY,
    });
    expect(mocks.insertEvent).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({ pending: true, note: PENDING_NOTE });
  });

  it("stages attendee emails, details and calendar, notifying when asked", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: ["a@x.com", "b@y.com"] });
    await tool.handler(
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
    const input = {
      summary: "Sync",
      description: "Agenda",
      location: "Room 1",
      ...TIMES,
      attendees: [{ email: "a@x.com" }, { email: "b@y.com" }],
    };
    expect(mocks.createEventSummary).toHaveBeenCalledWith(sdk.t, DOMAIN, {
      calendar: "team@x.com",
      input,
      notify: true,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.create",
      payload: { calendar: "team@x.com", input, sendUpdates: "all" },
      summary: SUMMARY,
    });
    expect(mocks.insertEvent).not.toHaveBeenCalled();
  });

  it("refuses invalid times before staging", async () => {
    mocks.toEventTimes.mockReturnValue({ ok: false, error: "end must be after start." });
    const result = await tool.handler(args(), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "end must be after start." });
    expect(mocks.resolveAttendees).not.toHaveBeenCalled();
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("refuses unresolved attendees before staging", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: false, unresolved: ["bob", "<@U9>"] });
    const result = await tool.handler(args({ attendees: ["bob", "<@U9>"] }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({
      error: "Couldn't find an email for: bob, <@U9>. Ask for their email address.",
    });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("returns a refused staging to Claude", async () => {
    sdk.connections.stageAction.mockResolvedValue({ ok: false, error: "No requester." });
    const result = await tool.handler(args(), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "No requester." });
    expect(mocks.insertEvent).not.toHaveBeenCalled();
  });
});
