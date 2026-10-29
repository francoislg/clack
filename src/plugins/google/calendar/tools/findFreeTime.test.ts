import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as SearchDatesModule from "../../searchDates.js";
import type * as CalendarApiModule from "../calendarApi.js";
import type * as AttendeesModule from "../attendees.js";
import type * as FreeTimeModule from "../freeTime.js";
import { createFindFreeTimeTool } from "./findFreeTime.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  parseSearchDate: vi.fn<typeof SearchDatesModule.parseSearchDate>(),
  getPrimaryTimeZone: vi.fn<typeof CalendarApiModule.getPrimaryTimeZone>(),
  queryFreeBusy: vi.fn<typeof CalendarApiModule.queryFreeBusy>(),
  resolveAttendees: vi.fn<typeof AttendeesModule.resolveAttendees>(),
  freeSlots: vi.fn<typeof FreeTimeModule.freeSlots>(),
}));

vi.mock("../../searchDates.js", async (importOriginal) => ({
  ...(await importOriginal<typeof SearchDatesModule>()),
  parseSearchDate: mocks.parseSearchDate,
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  getPrimaryTimeZone: mocks.getPrimaryTimeZone,
  queryFreeBusy: mocks.queryFreeBusy,
}));

vi.mock("../attendees.js", async (importOriginal) => ({
  ...(await importOriginal<typeof AttendeesModule>()),
  resolveAttendees: mocks.resolveAttendees,
}));

vi.mock("../freeTime.js", async (importOriginal) => ({
  ...(await importOriginal<typeof FreeTimeModule>()),
  freeSlots: mocks.freeSlots,
}));

const CTX = { sentinel: "turn-context" };
const START = "2026-10-26T13:00:00.000Z";
const END = "2026-10-27T13:00:00.000Z";
const HINT = "use an RFC 3339 date-time with an offset, or YYYY-MM-DD.";
const UTC_NOTE = "Times are UTC; convert them to the requester's time zone.";

type Tool = ReturnType<typeof createFindFreeTimeTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    attendees: undefined,
    timeMin: "min-input",
    timeMax: "max-input",
    durationMinutes: 30,
    anyTime: undefined,
    ...overrides,
  };
}

function parsesTo(min: string | undefined, max: string | undefined) {
  mocks.parseSearchDate.mockImplementation((value) => (value === "min-input" ? min : max));
}

describe("find_free_time", () => {
  let sdk: Pick<ClackSdk, "connections" | "getSlackClient">;
  let tool: Tool;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = {
      connections: createFakeConnections(),
      getSlackClient: vi.fn<ClackSdk["getSlackClient"]>(),
    };
    tool = createFindFreeTimeTool(sdk);
    parsesTo(START, END);
    mocks.resolveAttendees.mockResolvedValue({ ok: true, emails: ["ann@example.com"] });
    mocks.getPrimaryTimeZone.mockResolvedValue({ ok: true, value: "America/Montreal" });
    mocks.queryFreeBusy.mockResolvedValue({ ok: true, value: { calendars: {} } });
    mocks.freeSlots.mockReturnValue([]);
  });

  function expectNoGoogleCall() {
    expect(mocks.getPrimaryTimeZone).not.toHaveBeenCalled();
    expect(mocks.queryFreeBusy).not.toHaveBeenCalled();
  }

  it.each([
    ["timeMin", undefined, END],
    ["timeMax", START, undefined],
  ])("refuses an invalid %s", async (name, min, max) => {
    parsesTo(min, max);

    const result = await tool.handler(args(), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: `Invalid ${name}: ${HINT}` });
    expectNoGoogleCall();
  });

  it("refuses a window that ends before it starts", async () => {
    parsesTo(END, START);

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result)).toEqual({ error: "timeMax must be after timeMin." });
    expectNoGoogleCall();
  });

  it("refuses a window longer than 14 days", async () => {
    parsesTo(START, "2026-11-09T13:00:01.000Z");

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result)).toEqual({
      error: "The window from timeMin to timeMax can be at most 14 days.",
    });
    expectNoGoogleCall();
  });

  it("refuses when an attendee has no email", async () => {
    mocks.resolveAttendees.mockResolvedValue({ ok: false, unresolved: ["bob", "<@U123>"] });

    const result = await tool.handler(args({ attendees: ["bob", "<@U123>"] }), CTX);

    expect(mocks.resolveAttendees).toHaveBeenCalledWith(sdk, ["bob", "<@U123>"]);
    expect(parseToolResult(result)).toEqual({
      error: "Couldn't find an email for: bob, <@U123>. Ask for their email address.",
    });
    expectNoGoogleCall();
  });

  it("queries free/busy for the requester and the resolved emails", async () => {
    await tool.handler(args({ attendees: ["ann@example.com"] }), CTX);

    expect(mocks.parseSearchDate).toHaveBeenCalledWith("min-input");
    expect(mocks.parseSearchDate).toHaveBeenCalledWith("max-input");
    expect(mocks.getPrimaryTimeZone).toHaveBeenCalledWith(sdk, CTX);
    expect(mocks.queryFreeBusy).toHaveBeenCalledWith(sdk, CTX, {
      timeMin: START,
      timeMax: END,
      ids: ["primary", "ann@example.com"],
    });
  });

  it("returns the time-zone error", async () => {
    mocks.getPrimaryTimeZone.mockResolvedValue({ ok: false, error: "tz failed" });

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result)).toEqual({ error: "tz failed" });
    expect(mocks.queryFreeBusy).not.toHaveBeenCalled();
  });

  it("passes busy blocks to freeSlots and lists calendars with errors under unknown", async () => {
    mocks.queryFreeBusy.mockResolvedValue({
      ok: true,
      value: {
        calendars: {
          primary: { errors: [{ reason: "backendError" }] },
          "ann@example.com": {
            busy: [{ start: "2026-10-26T14:00:00Z", end: "2026-10-26T15:00:00Z" }],
          },
          "eve@example.com": { errors: [{ reason: "notFound" }] },
        },
      },
    });
    mocks.freeSlots.mockReturnValue([
      { start: Date.parse("2026-10-26T15:00:00Z"), end: Date.parse("2026-10-26T16:00:00Z") },
    ]);

    const result = await tool.handler(args({ anyTime: true }), CTX);

    expect(mocks.freeSlots).toHaveBeenCalledWith(
      [{ start: Date.parse("2026-10-26T14:00:00Z"), end: Date.parse("2026-10-26T15:00:00Z") }],
      { start: Date.parse(START), end: Date.parse(END) },
      30,
      { timeZone: "America/Montreal", anyTime: true },
    );
    expect(parseToolResult(result)).toEqual({
      timeZone: "America/Montreal",
      slots: [{ start: "2026-10-26T15:00:00.000Z", end: "2026-10-26T16:00:00.000Z" }],
      unknown: ["you", "eve@example.com"],
      notes: [UTC_NOTE],
    });
  });

  it("falls back to UTC and working hours when no time zone or anyTime is given", async () => {
    mocks.getPrimaryTimeZone.mockResolvedValue({ ok: true, value: undefined });

    const result = await tool.handler(args(), CTX);

    expect(mocks.freeSlots).toHaveBeenCalledWith([], expect.anything(), 30, {
      timeZone: "UTC",
      anyTime: false,
    });
    expect(parseToolResult(result)).toEqual({
      slots: [],
      notes: [UTC_NOTE, "No common free time in this window."],
    });
  });

  it("lists only the first 50 slots", async () => {
    const hour = 60 * 60 * 1000;
    const base = Date.parse(START);
    mocks.freeSlots.mockReturnValue(
      Array.from({ length: 51 }, (_, i) => ({ start: base + i * hour, end: base + i * hour + 1 })),
    );

    const result = await tool.handler(args(), CTX);

    const parsed = parseToolResult(result);
    expect(parsed.slots).toHaveLength(50);
    expect(parsed.notes).toEqual([UTC_NOTE, "Only the first 50 slots are listed."]);
  });
});
