import { describe, expect, it } from "vitest";
import { DESCRIPTION_CHARS, toEventView } from "./eventView.js";

describe("toEventView", () => {
  it("maps a timed event", () => {
    expect(
      toEventView({
        id: "e1",
        summary: "Standup",
        status: "confirmed",
        eventType: "default",
        location: "Room 1",
        start: { dateTime: "2026-10-23T09:00:00-04:00" },
        end: { dateTime: "2026-10-23T09:15:00-04:00" },
        organizer: { email: "a@example.com", displayName: "A", self: true },
        htmlLink: "https://calendar.google.com/e1",
        description: "Daily",
      }),
    ).toEqual({
      id: "e1",
      title: "Standup",
      status: "confirmed",
      eventType: "default",
      location: "Room 1",
      start: "2026-10-23T09:00:00-04:00",
      end: "2026-10-23T09:15:00-04:00",
      allDay: false,
      organizer: { email: "a@example.com", name: "A" },
      attendees: [],
      link: "https://calendar.google.com/e1",
      description: "Daily",
    });
  });

  it("maps an all-day event", () => {
    const view = toEventView({ start: { date: "2026-10-23" }, end: { date: "2026-10-24" } });
    expect(view).toEqual({ allDay: true, start: "2026-10-23", end: "2026-10-24", attendees: [] });
  });

  it("takes the conference link from the video entry point", () => {
    const view = toEventView({
      conferenceData: {
        entryPoints: [
          { entryPointType: "phone", uri: "tel:+1" },
          { entryPointType: "video", uri: "https://zoom.us/j/1" },
        ],
      },
    });
    expect(view.conferenceLink).toBe("https://zoom.us/j/1");
  });

  it("prefers hangoutLink over entry points", () => {
    const view = toEventView({
      hangoutLink: "https://meet.google.com/abc",
      conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://zoom.us/j/1" }] },
    });
    expect(view.conferenceLink).toBe("https://meet.google.com/abc");
  });

  it("cuts a long description at exactly DESCRIPTION_CHARS", () => {
    expect(DESCRIPTION_CHARS).toBe(2000);
    const view = toEventView({ description: "x".repeat(2001) });
    expect(view.description).toHaveLength(2000);
    expect(view.descriptionTruncated).toBe(true);
    const exact = toEventView({ description: "y".repeat(2000) });
    expect(exact.description).toHaveLength(2000);
    expect(exact).not.toHaveProperty("descriptionTruncated");
  });

  it("maps attendees and omits undefined or false flags", () => {
    const view = toEventView({
      attendees: [
        { email: "a@example.com", displayName: "A", responseStatus: "accepted", organizer: true },
        { email: "b@example.com", responseStatus: "tentative", optional: true, self: true },
        { email: "c@example.com", organizer: false, optional: false, self: false },
      ],
    });
    expect(view.attendees).toEqual([
      { email: "a@example.com", name: "A", response: "accepted", organizer: true },
      { email: "b@example.com", response: "tentative", optional: true, you: true },
      { email: "c@example.com" },
    ]);
  });

  it("sets seriesId from recurringEventId", () => {
    expect(toEventView({ recurringEventId: "series1" }).seriesId).toBe("series1");
  });

  it("omits seriesId when the event is not recurring", () => {
    expect(toEventView({ id: "e1" })).not.toHaveProperty("seriesId");
  });
});
