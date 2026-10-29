import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as CalendarApiModule from "../calendarApi.js";
import type * as CalendarQueryModule from "../calendarQuery.js";
import type * as EventViewModule from "../eventView.js";
import { createSearchCalendarTool } from "./searchCalendar.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  searchEvents: vi.fn<typeof CalendarApiModule.searchEvents>(),
  getPrimaryTimeZone: vi.fn<typeof CalendarApiModule.getPrimaryTimeZone>(),
  buildCalendarSearch: vi.fn<typeof CalendarQueryModule.buildCalendarSearch>(),
  toEventView: vi.fn<typeof EventViewModule.toEventView>(),
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  searchEvents: mocks.searchEvents,
  getPrimaryTimeZone: mocks.getPrimaryTimeZone,
}));

vi.mock("../calendarQuery.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarQueryModule>()),
  buildCalendarSearch: mocks.buildCalendarSearch,
}));

vi.mock("../eventView.js", async (importOriginal) => ({
  ...(await importOriginal<typeof EventViewModule>()),
  toEventView: mocks.toEventView,
}));

const CTX = { sentinel: "turn-context" };

type Tool = ReturnType<typeof createSearchCalendarTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    calendar: undefined,
    query: undefined,
    timeMin: undefined,
    timeMax: undefined,
    updatedAfter: undefined,
    eventTypes: undefined,
    includeCancelled: undefined,
    orderBy: undefined,
    limit: undefined,
    ...overrides,
  };
}

describe("search_calendar", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: Tool;
  let params: URLSearchParams;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createSearchCalendarTool(sdk);
    params = new URLSearchParams({ q: "standup" });
    mocks.buildCalendarSearch.mockReturnValue({ ok: true, value: { params, notes: [] } });
    mocks.searchEvents.mockResolvedValue({ ok: true, value: { items: [{ id: "e1" }] } });
    mocks.getPrimaryTimeZone.mockResolvedValue({ ok: true, value: "America/Montreal" });
    mocks.toEventView.mockReturnValue({ id: "view-e1", allDay: false, attendees: [] });
  });

  it("refuses without calling Google when the builder refuses", async () => {
    mocks.buildCalendarSearch.mockReturnValue({ ok: false, error: "Invalid timeMin: bad" });

    const result = await tool.handler(args({ timeMin: "nope" }), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Invalid timeMin: bad" });
    expect(mocks.searchEvents).not.toHaveBeenCalled();
    expect(mocks.getPrimaryTimeZone).not.toHaveBeenCalled();
  });

  it("builds the search from the args and forwards its params to the primary calendar", async () => {
    const input = args({ query: "standup", limit: 5 });

    const result = await tool.handler(input, CTX);

    expect(mocks.buildCalendarSearch).toHaveBeenCalledWith(input, expect.any(Date));
    expect(mocks.searchEvents).toHaveBeenCalledWith(sdk, CTX, "primary", params);
    expect(mocks.getPrimaryTimeZone).toHaveBeenCalledWith(sdk, CTX);
    expect(mocks.toEventView.mock.calls[0]?.[0]).toEqual({ id: "e1" });
    expect(parseToolResult(result)).toEqual({
      calendar: "primary",
      timeZone: "America/Montreal",
      events: [{ id: "view-e1", allDay: false, attendees: [] }],
    });
  });

  it("searches the given calendar", async () => {
    const result = await tool.handler(args({ calendar: "team@group" }), CTX);

    expect(mocks.searchEvents).toHaveBeenCalledWith(sdk, CTX, "team@group", params);
    expect(parseToolResult(result).calendar).toBe("team@group");
  });

  it("returns the search error", async () => {
    mocks.searchEvents.mockResolvedValue({ ok: false, error: "boom" });

    const result = await tool.handler(args(), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "boom" });
  });

  it("omits the time zone when it can't be read", async () => {
    mocks.getPrimaryTimeZone.mockResolvedValue({ ok: false, error: "tz failed" });

    const result = await tool.handler(args(), CTX);

    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).not.toHaveProperty("timeZone");
  });

  it("lists the builder's notes, then the empty and more-results notes", async () => {
    mocks.buildCalendarSearch.mockReturnValue({
      ok: true,
      value: { params, notes: ["Searched a to b."] },
    });
    mocks.searchEvents.mockResolvedValue({ ok: true, value: { items: [], nextPageToken: "t" } });

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result).notes).toEqual([
      "Searched a to b.",
      "Nothing matched this search.",
      "More events match this search; narrow it to see others.",
    ]);
  });

  it("reports nothing matched when Google returns no items", async () => {
    mocks.searchEvents.mockResolvedValue({ ok: true, value: {} });

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result)).toMatchObject({
      events: [],
      notes: ["Nothing matched this search."],
    });
  });
});
