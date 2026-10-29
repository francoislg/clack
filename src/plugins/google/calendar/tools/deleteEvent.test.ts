import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { createTestClackSdk, parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { NO_ACCESS_MESSAGE } from "../../googleApi.js";
import { GOOGLE_DICTIONARY } from "../../i18n.js";
import { createFakeConnections } from "../../testHelpers.connections.js";
import type * as ActionSummaryModule from "../actionSummary.js";
import type * as CalendarApiModule from "../calendarApi.js";
import type * as EventInputModule from "../eventInput.js";
import { createDeleteEventTool } from "./deleteEvent.js";

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn<typeof CalendarApiModule.getEvent>(),
  deleteEvent: vi.fn<typeof CalendarApiModule.deleteEvent>(),
  sendUpdatesFor: vi.fn<typeof EventInputModule.sendUpdatesFor>(),
  deleteEventSummary: vi.fn<typeof ActionSummaryModule.deleteEventSummary>(),
}));

vi.mock("../calendarApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof CalendarApiModule>()),
  getEvent: mocks.getEvent,
  deleteEvent: mocks.deleteEvent,
}));
vi.mock("../eventInput.js", async (importOriginal) => ({
  ...(await importOriginal<typeof EventInputModule>()),
  sendUpdatesFor: mocks.sendUpdatesFor,
}));
vi.mock("../actionSummary.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ActionSummaryModule>()),
  deleteEventSummary: mocks.deleteEventSummary,
}));

const CTX = { sentinel: "turn-context" };
const DOMAIN = "x.com";
const SUMMARY = "*Delete this calendar event?*";
const CURRENT = { id: "evt1", summary: "Sync", attendees: [{ email: "a@y.com" }] };
const PENDING_NOTE =
  "Nothing has been written yet. The requester sees a Confirm/Cancel prompt with these details, and the event is deleted only if they click Confirm. Tell them to confirm; do not say it is done.";

describe("delete_event", () => {
  let sdk: { connections: ReturnType<typeof createFakeConnections>; t: ClackSdk["t"] };
  let tool: ReturnType<typeof createDeleteEventTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    const clack = createTestClackSdk("google", "/tmp/google-delete-event-test").sdk;
    clack.registerDictionary(GOOGLE_DICTIONARY);
    sdk = { connections: createFakeConnections(), t: clack.t };
    tool = createDeleteEventTool(sdk, DOMAIN);
    mocks.sendUpdatesFor.mockImplementation((notify) => (notify === true ? "all" : "none"));
    mocks.getEvent.mockResolvedValue({ ok: true, value: CURRENT });
    mocks.deleteEventSummary.mockReturnValue(SUMMARY);
    sdk.connections.stageAction.mockResolvedValue({ ok: true });
  });

  it("reads the event and stages its deletion from the primary calendar without notifying", async () => {
    const result = await tool.handler(
      { eventId: "evt1", calendar: undefined, notify: undefined },
      CTX,
    );
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "primary", "evt1");
    expect(mocks.sendUpdatesFor).toHaveBeenCalledWith(undefined);
    expect(mocks.deleteEventSummary).toHaveBeenCalledWith(sdk.t, DOMAIN, {
      calendar: "primary",
      current: CURRENT,
      notify: false,
    });
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.delete",
      payload: { calendar: "primary", eventId: "evt1", sendUpdates: "none", title: "Sync" },
      summary: SUMMARY,
    });
    expect(mocks.deleteEvent).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({ pending: true, note: PENDING_NOTE });
  });

  it("stages a deletion from the given calendar that notifies when asked", async () => {
    mocks.getEvent.mockResolvedValue({ ok: true, value: { id: "evt1" } });
    await tool.handler({ eventId: "evt1", calendar: "team@x.com", notify: true }, CTX);
    expect(mocks.getEvent).toHaveBeenCalledWith(sdk, CTX, "team@x.com", "evt1");
    expect(sdk.connections.stageAction).toHaveBeenCalledWith(CTX, {
      key: "calendar.delete",
      payload: { calendar: "team@x.com", eventId: "evt1", sendUpdates: "all" },
      summary: SUMMARY,
    });
    expect(mocks.deleteEvent).not.toHaveBeenCalled();
  });

  it("returns a failed read to Claude and stages nothing", async () => {
    mocks.getEvent.mockResolvedValue({ ok: false, error: NO_ACCESS_MESSAGE });
    const result = await tool.handler(
      { eventId: "evt1", calendar: undefined, notify: undefined },
      CTX,
    );
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: NO_ACCESS_MESSAGE });
    expect(sdk.connections.stageAction).not.toHaveBeenCalled();
  });

  it("returns a refused staging to Claude", async () => {
    sdk.connections.stageAction.mockResolvedValue({ ok: false, error: "No requester." });
    const result = await tool.handler(
      { eventId: "evt1", calendar: undefined, notify: undefined },
      CTX,
    );
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "No requester." });
  });
});
