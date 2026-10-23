import { WebClient } from "@slack/web-api";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import { CALENDAR_API_URL } from "../constants.js";
import { CALENDAR_API_DISABLED_MESSAGE } from "./calendarApi.js";
import { createCreateEventTool } from "./tools/createEvent.js";
import { createFindFreeTimeTool } from "./tools/findFreeTime.js";
import { createSearchCalendarTool } from "./tools/searchCalendar.js";

const CTX = { sentinel: "turn-context" };
const NOW = "2026-10-23T14:00:00.000Z";
const PRIMARY_URL = `${CALENDAR_API_URL}/users/me/calendarList/primary`;
const EVENTS_URL = `${CALENDAR_API_URL}/calendars/primary/events`;
const FREEBUSY_URL = `${CALENDAR_API_URL}/freeBusy`;

function response(body: string, status = 200) {
  return { ok: true as const, status, headers: [], body };
}

function createClient() {
  return vi.mockObject(new WebClient());
}

type UsersInfoResponse = Awaited<ReturnType<ReturnType<typeof createClient>["users"]["info"]>>;

type SearchArgs = Parameters<ReturnType<typeof createSearchCalendarTool>["handler"]>[0];
type FreeTimeArgs = Parameters<ReturnType<typeof createFindFreeTimeTool>["handler"]>[0];
type CreateArgs = Parameters<ReturnType<typeof createCreateEventTool>["handler"]>[0];

function searchArgs(overrides: Partial<SearchArgs>): SearchArgs {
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

function createArgs(overrides: Partial<CreateArgs>): CreateArgs {
  return {
    title: "Sync",
    start: "2026-10-26T13:00:00Z",
    end: "2026-10-26T13:30:00Z",
    description: undefined,
    location: undefined,
    attendees: ["ana@example.com"],
    calendar: undefined,
    notify: undefined,
    ...overrides,
  };
}

const TIMED_EVENT = {
  id: "evt-planning",
  summary: "Quarterly planning",
  start: { dateTime: "2026-10-27T14:00:00Z" },
  end: { dateTime: "2026-10-27T15:00:00Z" },
  attendees: [{ email: "ana@example.com", responseStatus: "accepted" }],
  hangoutLink: "https://meet.google.com/abc-defg-hij",
};

const ALL_DAY_EVENT = {
  id: "evt-offsite",
  summary: "Planning offsite",
  start: { date: "2026-11-02" },
  end: { date: "2026-11-03" },
};

describe("google calendar tools (integration)", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let client: ReturnType<typeof createClient>;
  let sdk: Pick<ClackSdk, "connections" | "getSlackClient">;
  let apiDisabled: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    apiDisabled = false;
    client = createClient();
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>(async (_ctx, _provider, url, init) => {
      if (apiDisabled && url.startsWith(CALENDAR_API_URL)) {
        return response(
          JSON.stringify({ error: { errors: [{ reason: "accessNotConfigured" }] } }),
          403,
        );
      }
      const method = init?.method ?? "GET";
      if (method === "GET" && url === PRIMARY_URL) {
        return response(
          JSON.stringify({ id: "me@example.com", timeZone: "America/Toronto", primary: true }),
        );
      }
      if (method === "GET" && url.startsWith(`${EVENTS_URL}?`)) {
        return response(JSON.stringify({ items: [TIMED_EVENT, ALL_DAY_EVENT] }));
      }
      if (method === "POST" && url === FREEBUSY_URL) {
        return response(
          JSON.stringify({
            calendars: {
              primary: { busy: [{ start: "2026-10-26T14:00:00Z", end: "2026-10-26T15:00:00Z" }] },
              "ana@example.com": {
                busy: [{ start: "2026-10-26T15:00:00Z", end: "2026-10-26T16:00:00Z" }],
              },
            },
          }),
        );
      }
      if (method === "POST" && url.startsWith(`${EVENTS_URL}?sendUpdates=`)) {
        const posted = JSON.parse(String(init?.body));
        return response(
          JSON.stringify({
            id: "evt1",
            summary: posted.summary,
            start: posted.start,
            end: posted.end,
            attendees: posted.attendees,
          }),
        );
      }
      return response("", 404);
    });
    sdk = { connections: { fetch }, getSlackClient: () => client };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const urlsCalled = (): string[] => fetch.mock.calls.map((call) => call[2]);

  it("search_calendar searches a year ahead with the query and names the time zone", async () => {
    const tool = createSearchCalendarTool(sdk);
    const parsed = parseToolResult(await tool.handler(searchArgs({ query: "planning" }), CTX));

    const eventsUrl = urlsCalled().find((url) => url.startsWith(`${EVENTS_URL}?`));
    expect(eventsUrl).toBeDefined();
    const params = new URL(String(eventsUrl)).searchParams;
    expect(params.get("singleEvents")).toBe("true");
    expect(params.get("q")).toBe("planning");
    expect(params.get("orderBy")).toBe("startTime");
    expect(params.get("timeMin")).toBe(NOW);
    expect(params.get("timeMax")).toBe("2027-10-24T14:00:00.000Z");

    expect(parsed.timeZone).toBe("America/Toronto");
    expect(parsed.events).toEqual([
      {
        id: "evt-planning",
        title: "Quarterly planning",
        start: "2026-10-27T14:00:00Z",
        end: "2026-10-27T15:00:00Z",
        allDay: false,
        attendees: [{ email: "ana@example.com", response: "accepted" }],
        conferenceLink: "https://meet.google.com/abc-defg-hij",
      },
      {
        id: "evt-offsite",
        title: "Planning offsite",
        start: "2026-11-02",
        end: "2026-11-03",
        allDay: true,
        attendees: [],
      },
    ]);
    expect(parsed.notes).toContain(`Searched ${NOW} to 2027-10-24T14:00:00.000Z.`);
  });

  it("find_free_time intersects everyone's busy time with Toronto working hours", async () => {
    const ana: UsersInfoResponse = {
      ok: true,
      user: { id: "U0ANA", profile: { email: "ana@example.com" } },
    };
    client.users.info.mockResolvedValue(ana);
    const tool = createFindFreeTimeTool(sdk);

    const args: FreeTimeArgs = {
      attendees: ["<@U0ANA>"],
      timeMin: "2026-10-26T00:00:00Z",
      timeMax: "2026-10-27T00:00:00Z",
      durationMinutes: 30,
      anyTime: undefined,
    };
    const parsed = parseToolResult(await tool.handler(args, CTX));

    expect(client.users.info).toHaveBeenCalledWith({ user: "U0ANA" });
    const freeBusyCall = fetch.mock.calls.find((call) => call[2] === FREEBUSY_URL);
    expect(freeBusyCall?.[3]?.method).toBe("POST");
    expect(JSON.parse(String(freeBusyCall?.[3]?.body)).items).toEqual([
      { id: "primary" },
      { id: "ana@example.com" },
    ]);
    expect(parsed.timeZone).toBe("America/Toronto");
    expect(parsed.slots).toEqual([
      { start: "2026-10-26T13:00:00.000Z", end: "2026-10-26T14:00:00.000Z" },
      { start: "2026-10-26T16:00:00.000Z", end: "2026-10-26T21:00:00.000Z" },
    ]);
  });

  it("create_event does not notify guests unless asked", async () => {
    const tool = createCreateEventTool(sdk);
    const quiet = parseToolResult(await tool.handler(createArgs({}), CTX));
    expect(urlsCalled().at(-1)).toBe(`${EVENTS_URL}?sendUpdates=none`);
    expect(quiet.guestsNotified).toBe(false);
    expect(quiet.event).toMatchObject({
      id: "evt1",
      title: "Sync",
      attendees: [{ email: "ana@example.com" }],
    });

    const notified = parseToolResult(await tool.handler(createArgs({ notify: true }), CTX));
    expect(urlsCalled().at(-1)).toBe(`${EVENTS_URL}?sendUpdates=all`);
    expect(notified.guestsNotified).toBe(true);
    expect(notified.event).toMatchObject({ id: "evt1", title: "Sync" });
  });

  it("search_calendar reports the Calendar API being disabled", async () => {
    apiDisabled = true;
    const tool = createSearchCalendarTool(sdk);

    const result = await tool.handler(searchArgs({ query: "planning" }), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: CALENDAR_API_DISABLED_MESSAGE });
  });
});
