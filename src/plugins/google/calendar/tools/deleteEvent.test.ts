import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as CalendarApiModule from "../calendarApi.js";
import { EVENT_PERMISSION_MESSAGE } from "../calendarApi.js";
import type * as EventInputModule from "../eventInput.js";
import { createDeleteEventTool } from "./deleteEvent.js";

const mocks = vi.hoisted(() => ({
  deleteEvent: vi.fn<typeof CalendarApiModule.deleteEvent>(),
  sendUpdatesFor: vi.fn<typeof EventInputModule.sendUpdatesFor>(),
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  deleteEvent: mocks.deleteEvent,
}));
vi.mock("../eventInput.js", async (importOriginal) => ({
  ...(await importOriginal<typeof EventInputModule>()),
  sendUpdatesFor: mocks.sendUpdatesFor,
}));

const CTX = { sentinel: "turn-context" };

describe("delete_event", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: ReturnType<typeof createDeleteEventTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: { fetch: vi.fn<ClackSdk["connections"]["fetch"]>() } };
    tool = createDeleteEventTool(sdk);
    mocks.sendUpdatesFor.mockImplementation((notify) => (notify === true ? "all" : "none"));
    mocks.deleteEvent.mockResolvedValue({ ok: true, value: undefined });
  });

  it("deletes from the primary calendar without notifying by default", async () => {
    const result = await tool.handler(
      { eventId: "evt1", calendar: undefined, notify: undefined },
      CTX,
    );
    expect(mocks.sendUpdatesFor).toHaveBeenCalledWith(undefined);
    expect(mocks.deleteEvent).toHaveBeenCalledWith(sdk, CTX, "primary", "evt1", "none");
    expect(parseToolResult(result)).toEqual({ deleted: "evt1", guestsNotified: false });
  });

  it("deletes from the given calendar and notifies when asked", async () => {
    const result = await tool.handler(
      { eventId: "evt1", calendar: "team@x.com", notify: true },
      CTX,
    );
    expect(mocks.deleteEvent).toHaveBeenCalledWith(sdk, CTX, "team@x.com", "evt1", "all");
    expect(parseToolResult(result)).toEqual({ deleted: "evt1", guestsNotified: true });
  });

  it("passes the permission error through", async () => {
    mocks.deleteEvent.mockResolvedValue({ ok: false, error: EVENT_PERMISSION_MESSAGE });
    const result = await tool.handler(
      { eventId: "evt1", calendar: undefined, notify: undefined },
      CTX,
    );
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: EVENT_PERMISSION_MESSAGE });
  });
});
