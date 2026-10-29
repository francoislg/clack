import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as CalendarApiModule from "../calendarApi.js";
import { createListCalendarsTool } from "./listCalendars.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  listCalendars: vi.fn<typeof CalendarApiModule.listCalendars>(),
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  listCalendars: mocks.listCalendars,
}));

const CTX = { sentinel: "turn-context" };

describe("list_calendars", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: ReturnType<typeof createListCalendarsTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createListCalendarsTool(sdk);
  });

  it("maps calendars and reports the primary calendar's time zone", async () => {
    mocks.listCalendars.mockResolvedValue({
      ok: true,
      value: {
        more: false,
        calendars: [
          {
            id: "me@example.com",
            summary: "Me",
            accessRole: "owner",
            timeZone: "America/Montreal",
            primary: true,
          },
          {
            id: "team@group",
            summary: "Team",
            summaryOverride: "My team",
            accessRole: "reader",
            timeZone: "Europe/Paris",
            primary: false,
          },
        ],
      },
    });

    const result = await tool.handler({}, CTX);

    expect(mocks.listCalendars).toHaveBeenCalledWith(sdk, CTX);
    expect(parseToolResult(result)).toEqual({
      primaryTimeZone: "America/Montreal",
      calendars: [
        {
          id: "me@example.com",
          name: "Me",
          accessRole: "owner",
          timeZone: "America/Montreal",
          primary: true,
        },
        { id: "team@group", name: "My team", accessRole: "reader", timeZone: "Europe/Paris" },
      ],
    });
  });

  it("notes that more calendars exist when Google has another page", async () => {
    mocks.listCalendars.mockResolvedValue({
      ok: true,
      value: {
        more: true,
        calendars: [{ id: "team@group", summary: "Team", accessRole: "reader" }],
      },
    });

    const result = await tool.handler({}, CTX);

    expect(parseToolResult(result)).toEqual({
      calendars: [{ id: "team@group", name: "Team", accessRole: "reader" }],
      notes: ["More calendars exist than are listed here."],
    });
  });

  it("returns the API error", async () => {
    mocks.listCalendars.mockResolvedValue({ ok: false, error: "boom" });

    const result = await tool.handler({}, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "boom" });
  });
});
