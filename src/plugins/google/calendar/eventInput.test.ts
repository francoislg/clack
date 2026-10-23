import { describe, it, expect } from "vitest";
import { INVALID_DATE_HINT } from "../searchDates.js";
import { sendUpdatesFor, toEventTimes } from "./eventInput.js";

describe("toEventTimes", () => {
  it("reads two dates as an all-day event", () => {
    expect(toEventTimes("2026-10-23", "2026-10-24")).toEqual({
      ok: true,
      value: { start: { date: "2026-10-23" }, end: { date: "2026-10-24" } },
    });
  });

  it("keeps date-times as given", () => {
    expect(toEventTimes("2026-10-23T09:00:00-04:00", "2026-10-23T10:00:00-04:00")).toEqual({
      ok: true,
      value: {
        start: { dateTime: "2026-10-23T09:00:00-04:00" },
        end: { dateTime: "2026-10-23T10:00:00-04:00" },
      },
    });
  });

  it("refuses an invalid start", () => {
    expect(toEventTimes("tomorrow", "2026-10-24")).toEqual({
      ok: false,
      error: `Invalid start: ${INVALID_DATE_HINT}`,
    });
  });

  it("refuses an invalid end", () => {
    expect(toEventTimes("2026-10-23", "2026-02-30")).toEqual({
      ok: false,
      error: `Invalid end: ${INVALID_DATE_HINT}`,
    });
  });

  it("refuses a date mixed with a date-time", () => {
    expect(toEventTimes("2026-10-23", "2026-10-23T10:00:00Z")).toEqual({
      ok: false,
      error: "start and end must both be dates (all-day) or both be date-times.",
    });
  });

  it("refuses an all-day end on the start day", () => {
    expect(toEventTimes("2026-10-23", "2026-10-23")).toEqual({
      ok: false,
      error: "end must be after start.",
    });
  });

  it("compares date-times across offsets", () => {
    expect(toEventTimes("2026-10-23T10:00:00-04:00", "2026-10-23T13:00:00Z")).toEqual({
      ok: false,
      error: "end must be after start.",
    });
  });
});

describe("sendUpdatesFor", () => {
  it("notifies only when notify is true", () => {
    expect(sendUpdatesFor(true)).toBe("all");
    expect(sendUpdatesFor(false)).toBe("none");
    expect(sendUpdatesFor(undefined)).toBe("none");
  });
});
