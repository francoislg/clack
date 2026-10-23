import { describe, expect, it } from "vitest";
import {
  buildCalendarSearch,
  type CalendarSearch,
  type CalendarSearchArgs,
  DEFAULT_SEARCH_LIMIT,
} from "./calendarQuery.js";

const NOW = new Date("2026-10-23T14:00:00Z");

function search(args: CalendarSearchArgs): CalendarSearch {
  const result = buildCalendarSearch(args, NOW);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function failure(args: CalendarSearchArgs): string {
  const result = buildCalendarSearch(args, NOW);
  if (result.ok) throw new Error("expected a failure");
  return result.error;
}

describe("buildCalendarSearch", () => {
  it("defaults to a 31-day window from now without a query, and notes it", () => {
    const { params, notes } = search({});
    expect([...params]).toEqual([
      ["singleEvents", "true"],
      ["timeMin", "2026-10-23T14:00:00.000Z"],
      ["timeMax", "2026-11-23T14:00:00.000Z"],
      ["maxResults", String(DEFAULT_SEARCH_LIMIT)],
      ["orderBy", "startTime"],
    ]);
    expect(notes).toEqual(["Searched 2026-10-23T14:00:00.000Z to 2026-11-23T14:00:00.000Z."]);
  });

  it("defaults to a 366-day window with a query", () => {
    const { params, notes } = search({ query: "offsite" });
    expect(params.get("timeMax")).toBe("2027-10-24T14:00:00.000Z");
    expect(params.get("q")).toBe("offsite");
    expect(notes).toEqual(["Searched 2026-10-23T14:00:00.000Z to 2027-10-24T14:00:00.000Z."]);
  });

  it("uses an explicit window without a note", () => {
    const { params, notes } = search({
      timeMin: "2026-10-01T09:00:00-04:00",
      timeMax: "2026-10-05",
    });
    expect(params.get("timeMin")).toBe("2026-10-01T13:00:00.000Z");
    expect(params.get("timeMax")).toBe("2026-10-05T00:00:00.000Z");
    expect(notes).toEqual([]);
  });

  it("starts at now when only timeMax is given, and notes it", () => {
    const { params, notes } = search({ timeMax: "2026-10-30" });
    expect(params.get("timeMin")).toBe("2026-10-23T14:00:00.000Z");
    expect(params.get("timeMax")).toBe("2026-10-30T00:00:00.000Z");
    expect(notes).toEqual(["Searched 2026-10-23T14:00:00.000Z to 2026-10-30T00:00:00.000Z."]);
  });

  it("reads a YYYY-MM-DD timeMin as midnight UTC", () => {
    const { params } = search({ timeMin: "2026-11-02" });
    expect(params.get("timeMin")).toBe("2026-11-02T00:00:00.000Z");
    expect(params.get("timeMax")).toBe("2026-12-03T00:00:00.000Z");
  });

  it.each(["timeMin", "timeMax", "updatedAfter"] as const)("names an invalid %s", (name) => {
    expect(failure({ [name]: "next week" })).toBe(
      `Invalid ${name}: use an RFC 3339 date-time with an offset, or YYYY-MM-DD.`,
    );
  });

  it("reports the first invalid date in argument order", () => {
    expect(failure({ updatedAfter: "x", timeMax: "y" })).toMatch(/^Invalid timeMax:/);
  });

  it("refuses timeMax equal to timeMin", () => {
    expect(failure({ timeMin: "2026-10-01", timeMax: "2026-10-01T00:00:00Z" })).toBe(
      "timeMax must be after timeMin.",
    );
  });

  it("refuses timeMax before timeMin", () => {
    expect(failure({ timeMin: "2026-10-05", timeMax: "2026-10-01" })).toBe(
      "timeMax must be after timeMin.",
    );
  });

  it("refuses a timeMax alone that is not after now", () => {
    expect(failure({ timeMax: "2026-10-23" })).toBe("timeMax must be after timeMin.");
  });

  it("refuses a window over 31 days without a query", () => {
    expect(failure({ timeMin: "2026-10-01", timeMax: "2026-11-01T00:00:01Z" })).toBe(
      "The window from timeMin to timeMax can be at most 31 days (366 with a query).",
    );
  });

  it("allows exactly 31 days without a query", () => {
    expect(search({ timeMin: "2026-10-01", timeMax: "2026-11-01" }).notes).toEqual([]);
  });

  it("refuses a window over 366 days with a query", () => {
    expect(failure({ query: "x", timeMin: "2026-01-01", timeMax: "2027-01-03" })).toBe(
      "The window from timeMin to timeMax can be at most 366 days.",
    );
  });

  it("adds q, updatedMin, deduped eventTypes, showDeleted and orderBy updated in order", () => {
    const { params } = search({
      query: "review",
      timeMin: "2026-10-01",
      timeMax: "2026-10-10",
      updatedAfter: "2026-09-01T12:00:00+02:00",
      eventTypes: ["outOfOffice", "focusTime", "outOfOffice", "default"],
      includeCancelled: true,
      orderBy: "updated",
      limit: 5,
    });
    expect([...params]).toEqual([
      ["singleEvents", "true"],
      ["timeMin", "2026-10-01T00:00:00.000Z"],
      ["timeMax", "2026-10-10T00:00:00.000Z"],
      ["maxResults", "5"],
      ["q", "review"],
      ["updatedMin", "2026-09-01T10:00:00.000Z"],
      ["eventTypes", "outOfOffice"],
      ["eventTypes", "focusTime"],
      ["eventTypes", "default"],
      ["showDeleted", "true"],
      ["orderBy", "updated"],
    ]);
  });

  it("adds nothing when includeCancelled is false", () => {
    expect(search({ includeCancelled: false }).params.has("showDeleted")).toBe(false);
  });

  it("orders by start time when orderBy is start", () => {
    expect(search({ orderBy: "start" }).params.get("orderBy")).toBe("startTime");
  });

  it("uses the default limit and a given one", () => {
    expect(search({}).params.get("maxResults")).toBe("20");
    expect(search({ limit: 50 }).params.get("maxResults")).toBe("50");
  });
});
