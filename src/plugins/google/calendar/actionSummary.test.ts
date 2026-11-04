import { beforeEach, describe, expect, it } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { createTestClackSdk } from "../../../plugins-sdk/testHelpers.js";
import { GOOGLE_DICTIONARY } from "../i18n.js";
import {
  createEventSummary,
  deleteEventSummary,
  escapeMrkdwn,
  MAX_SUMMARY_CHARS,
  respondEventSummary,
  updateEventSummary,
} from "./actionSummary.js";

const START = { dateTime: "2026-10-23T09:00:00-04:00" };
const END = { dateTime: "2026-10-23T10:00:00-04:00" };

describe("calendar action summaries", () => {
  let t: ClackSdk["t"];

  beforeEach(() => {
    const clack = createTestClackSdk("google", "/tmp/google-action-summary-test").sdk;
    clack.registerDictionary(GOOGLE_DICTIONARY);
    t = clack.t;
  });

  it("escapes Slack mrkdwn control characters", () => {
    expect(escapeMrkdwn("a & <b> c")).toBe("a &amp; &lt;b&gt; c");
  });

  it("lists every field of a new event, marking guests outside the workspace domain", () => {
    const summary = createEventSummary(t, "example.com", {
      calendar: "primary",
      input: {
        summary: "Sync",
        start: START,
        end: END,
        location: "Room 1",
        description: "Agenda",
        attendees: [{ email: "ana@example.com" }, { email: "bob@other.org" }],
      },
      notify: true,
    });
    expect(summary).toBe(
      [
        "*Create this calendar event?*",
        "*Calendar:* primary",
        "*Title:* Sync",
        "*Time:* 2026-10-23T09:00:00-04:00 – 2026-10-23T10:00:00-04:00",
        "*Guests:* ana@example.com, bob@other.org (outside example.com)",
        "*Notify guests:* yes",
        "*Location:* Room 1",
        "*Description:* Agenda",
      ].join("\n"),
    );
  });

  it("marks no guest when the workspace domain is empty", () => {
    const summary = createEventSummary(t, "", {
      calendar: "primary",
      input: { summary: "Sync", start: START, end: END, attendees: [{ email: "bob@other.org" }] },
      notify: false,
    });
    expect(summary).toContain("*Guests:* bob@other.org\n");
    expect(summary).not.toContain("outside");
    expect(summary).toContain("*Notify guests:* no");
  });

  it("counts the guests in the domain when the list is long, still listing every outside guest", () => {
    const inside = Array.from({ length: 80 }, (_, i) => ({ email: `person${i}@example.com` }));
    const summary = createEventSummary(t, "example.com", {
      calendar: "primary",
      input: {
        summary: "All hands",
        start: START,
        end: END,
        attendees: [...inside, { email: "bob@other.org" }],
      },
      notify: false,
    });
    expect(summary).toContain(
      "*Guests:* bob@other.org (outside example.com), 80 people in example.com\n",
    );
    expect(summary).not.toContain("person0@example.com");
    expect(summary.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
  });

  it("says when there are no guests", () => {
    const summary = createEventSummary(t, "example.com", {
      calendar: "primary",
      input: { summary: "Sync", start: START, end: END },
      notify: false,
    });
    expect(summary).toContain("*Guests:* none");
  });

  it("escapes user-provided values", () => {
    const summary = createEventSummary(t, "example.com", {
      calendar: "a&b",
      input: {
        summary: "<!channel> & co",
        start: START,
        end: END,
        location: "<Room>",
        description: "x < y",
      },
      notify: false,
    });
    expect(summary).toContain("*Calendar:* a&amp;b");
    expect(summary).toContain("*Title:* &lt;!channel&gt; &amp; co");
    expect(summary).toContain("*Location:* &lt;Room&gt;");
    expect(summary).toContain("*Description:* x &lt; y");
    expect(summary).not.toContain("<");
  });

  it("cuts the description so the whole summary stays under the limit", () => {
    const summary = createEventSummary(t, "example.com", {
      calendar: "primary",
      input: { summary: "Sync", start: START, end: END, description: "&".repeat(5000) },
      notify: false,
    });
    expect(summary.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    expect(summary.length).toBeLessThan(2900);
    expect(summary.endsWith("&amp;…")).toBe(true);
  });

  it("shows changed title and time as current → new, and the resulting guests", () => {
    const summary = updateEventSummary(t, "example.com", {
      calendar: "primary",
      current: {
        summary: "Sync",
        start: START,
        end: END,
        description: "Old",
        attendees: [{ email: "ana@example.com" }],
      },
      patch: {
        summary: "Weekly sync",
        start: { date: "2026-10-24" },
        end: { date: "2026-10-25" },
        description: "New agenda",
        attendees: [{ email: "carl@other.org" }],
      },
      notify: false,
    });
    expect(summary).toBe(
      [
        "*Change this calendar event?*",
        "*Calendar:* primary",
        "*Title:* Sync → Weekly sync",
        "*Time:* 2026-10-23T09:00:00-04:00 – 2026-10-23T10:00:00-04:00 → 2026-10-24 – 2026-10-25",
        "*Guests:* carl@other.org (outside example.com)",
        "*Notify guests:* no",
        "*Description:* New agenda",
      ].join("\n"),
    );
  });

  it("keeps the current title, time and guests and leaves out an unchanged description", () => {
    const summary = updateEventSummary(t, "example.com", {
      calendar: "primary",
      current: {
        summary: "Sync",
        start: START,
        end: END,
        description: "Same",
        attendees: [{ email: "ana@example.com" }],
      },
      patch: { description: "Same", location: "Room 2" },
      notify: true,
    });
    expect(summary).toContain("*Title:* Sync\n");
    expect(summary).toContain("*Time:* 2026-10-23T09:00:00-04:00 – 2026-10-23T10:00:00-04:00\n");
    expect(summary).toContain("*Guests:* ana@example.com\n");
    expect(summary).toContain("*Location:* Room 2");
    expect(summary).not.toContain("Description");
  });

  it("describes the event a removal would drop, with its guests", () => {
    const summary = deleteEventSummary(t, "example.com", {
      calendar: "team@example.com",
      current: { start: START, end: END, attendees: [{ email: "bob@other.org" }] },
      notify: true,
    });
    expect(summary).toBe(
      [
        "*Delete this calendar event?*",
        "*Calendar:* team@example.com",
        "*Title:* (no title)",
        "*Time:* 2026-10-23T09:00:00-04:00 – 2026-10-23T10:00:00-04:00",
        "*Guests:* bob@other.org (outside example.com)",
        "*Notify guests:* yes",
      ].join("\n"),
    );
  });

  describe("respondEventSummary", () => {
    it("asks about one occurrence, with no note, and notifies the organizer", () => {
      const summary = respondEventSummary(t, {
        title: "Sync <1>",
        start: START,
        end: END,
        series: false,
        comment: undefined,
        notify: true,
      });
      expect(summary).toBe(
        [
          "*Respond to this invitation?*",
          "*Title:* Sync &lt;1&gt;",
          "*Time:* 2026-10-23T09:00:00-04:00 – 2026-10-23T10:00:00-04:00",
          "*Applies to:* this occurrence only",
          "*Notify the organizer:* yes",
        ].join("\n"),
      );
    });

    it("asks about the whole series with an escaped note, without notifying", () => {
      const summary = respondEventSummary(t, {
        title: undefined,
        start: START,
        end: END,
        series: true,
        comment: "Late <by> 5 & more",
        notify: false,
      });
      expect(summary).toBe(
        [
          "*Respond to this invitation?*",
          "*Title:* (no title)",
          "*Time:* 2026-10-23T09:00:00-04:00 – 2026-10-23T10:00:00-04:00",
          "*Applies to:* every occurrence",
          "*Note to the organizer:* Late &lt;by&gt; 5 &amp; more",
          "*Notify the organizer:* no",
        ].join("\n"),
      );
    });

    it("cuts a long note so the summary stays under the limit, keeping the notify line", () => {
      const summary = respondEventSummary(t, {
        title: "Sync",
        start: START,
        end: END,
        series: false,
        comment: "x".repeat(5_000),
        notify: true,
      });
      expect(summary.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
      expect(summary).toContain("*Note to the organizer:* xxx");
      expect(summary).toContain("…");
      expect(summary.endsWith("*Notify the organizer:* yes")).toBe(true);
    });
  });
});
