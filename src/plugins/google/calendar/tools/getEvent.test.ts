import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as CalendarApiModule from "../calendarApi.js";
import type * as EventViewModule from "../eventView.js";
import { createGetEventTool } from "./getEvent.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn<typeof CalendarApiModule.getEvent>(),
  toEventView: vi.fn<typeof EventViewModule.toEventView>(),
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  getEvent: mocks.getEvent,
}));

vi.mock("../eventView.js", async (importOriginal) => ({
  ...(await importOriginal<typeof EventViewModule>()),
  toEventView: mocks.toEventView,
}));

const CTX = { sentinel: "turn-context" };

describe("get_event", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: ReturnType<typeof createGetEventTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createGetEventTool(sdk);
    mocks.getEvent.mockResolvedValue({ ok: true, value: { id: "evt", summary: "Sync" } });
    mocks.toEventView.mockReturnValue({ id: "evt", title: "Sync", allDay: false, attendees: [] });
  });

  it("reads the event from the primary calendar by default and returns its view", async () => {
    const result = await tool.handler({ eventId: "evt", calendar: undefined }, CTX);

    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "primary", "evt");
    expect(mocks.toEventView).toHaveBeenCalledWith({ id: "evt", summary: "Sync" });
    expect(parseToolResult(result)).toEqual({
      event: { id: "evt", title: "Sync", allDay: false, attendees: [] },
    });
  });

  it("reads from the given calendar", async () => {
    await tool.handler({ eventId: "evt", calendar: "team@group" }, CTX);

    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "team@group", "evt");
  });

  it("returns the API error", async () => {
    mocks.getEvent.mockResolvedValue({ ok: false, error: "Not found" });

    const result = await tool.handler({ eventId: "evt", calendar: undefined }, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Not found" });
    expect(mocks.toEventView).not.toHaveBeenCalled();
  });
});
