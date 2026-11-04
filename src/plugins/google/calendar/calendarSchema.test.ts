import { describe, expect, it } from "vitest";
import {
  attendeeZod,
  calendarEventZod,
  calendarListEntryZod,
  calendarListZod,
  eventDateZod,
  eventsListZod,
  freeBusyZod,
} from "./calendarSchema.js";

const sampleEvent = {
  kind: "calendar#event",
  id: "evt1",
  status: "confirmed",
  summary: "Standup",
  description: "Daily sync",
  location: "Room 1",
  start: { dateTime: "2026-10-23T09:00:00-04:00", timeZone: "America/Toronto" },
  end: { dateTime: "2026-10-23T09:15:00-04:00", timeZone: "America/Toronto" },
  attendees: [
    { email: "a@example.com", displayName: "A", responseStatus: "accepted", organizer: true },
    { email: "b@example.com", responseStatus: "needsAction", optional: true, self: true },
  ],
  organizer: { email: "a@example.com", displayName: "A", self: false },
  hangoutLink: "https://meet.google.com/abc",
  conferenceData: {
    entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/abc", label: "x" }],
  },
  htmlLink: "https://calendar.google.com/event?eid=1",
  eventType: "default",
};

describe("calendarListEntryZod / calendarListZod", () => {
  it("accepts a realistic list with unknown keys", () => {
    const parsed = calendarListZod.parse({
      kind: "calendar#calendarList",
      items: [
        {
          id: "primary@example.com",
          summary: "Me",
          summaryOverride: "Mine",
          timeZone: "America/Toronto",
          accessRole: "owner",
          primary: true,
          backgroundColor: "#fff",
        },
      ],
      nextPageToken: "tok",
    });
    expect(parsed.items?.[0]?.primary).toBe(true);
    expect(parsed.nextPageToken).toBe("tok");
  });

  it("tolerates missing fields", () => {
    expect(calendarListZod.parse({})).toEqual({});
    expect(calendarListEntryZod.parse({})).toEqual({});
  });
});

describe("eventDateZod / attendeeZod", () => {
  it("accepts samples and missing fields", () => {
    expect(eventDateZod.parse({ date: "2026-10-23", extra: 1 }).date).toBe("2026-10-23");
    expect(eventDateZod.parse({})).toEqual({});
    expect(attendeeZod.parse({ email: "x@example.com", extra: 1 }).email).toBe("x@example.com");
    expect(attendeeZod.parse({})).toEqual({});
  });
});

describe("calendarEventZod / eventsListZod", () => {
  it("accepts a realistic event with unknown keys", () => {
    const parsed = calendarEventZod.parse(sampleEvent);
    expect(parsed.summary).toBe("Standup");
    expect(parsed.attendees).toHaveLength(2);
    expect(parsed.conferenceData?.entryPoints?.[0]?.uri).toBe("https://meet.google.com/abc");
  });

  it("parses recurringEventId when present", () => {
    expect(
      calendarEventZod.parse({ ...sampleEvent, recurringEventId: "series1" }).recurringEventId,
    ).toBe("series1");
  });

  it("leaves recurringEventId absent when the event has none", () => {
    expect(calendarEventZod.parse(sampleEvent)).not.toHaveProperty("recurringEventId");
  });

  it("tolerates missing fields", () => {
    expect(calendarEventZod.parse({})).toEqual({});
    expect(eventsListZod.parse({})).toEqual({});
  });

  it("accepts an events list", () => {
    const parsed = eventsListZod.parse({
      kind: "calendar#events",
      items: [sampleEvent],
      nextPageToken: "n",
      timeZone: "America/Toronto",
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.timeZone).toBe("America/Toronto");
  });
});

describe("freeBusyZod", () => {
  it("accepts a realistic response with unknown keys", () => {
    const parsed = freeBusyZod.parse({
      kind: "calendar#freeBusy",
      timeMin: "2026-10-23T00:00:00Z",
      calendars: {
        "a@example.com": {
          busy: [{ start: "2026-10-23T13:00:00Z", end: "2026-10-23T14:00:00Z" }],
        },
        "b@example.com": { errors: [{ domain: "global", reason: "notFound" }] },
      },
    });
    expect(parsed.calendars?.["a@example.com"]?.busy).toHaveLength(1);
    expect(parsed.calendars?.["b@example.com"]?.errors?.[0]?.reason).toBe("notFound");
  });

  it("tolerates missing fields", () => {
    expect(freeBusyZod.parse({})).toEqual({});
    expect(freeBusyZod.parse({ calendars: { x: {} } }).calendars?.x).toEqual({});
  });
});
