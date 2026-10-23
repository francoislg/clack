import { describe, expect, it } from "vitest";
import { INVALID_DATE_HINT, parseSearchDate } from "./searchDates.js";

describe("parseSearchDate", () => {
  it("reads a YYYY-MM-DD date as midnight UTC", () => {
    expect(parseSearchDate("2026-10-23")).toBe("2026-10-23T00:00:00.000Z");
  });

  it("converts an instant with an offset to UTC", () => {
    expect(parseSearchDate("2026-10-23T09:30:00-04:00")).toBe("2026-10-23T13:30:00.000Z");
  });

  it("accepts a Z instant without seconds", () => {
    expect(parseSearchDate("2026-10-23T09:30Z")).toBe("2026-10-23T09:30:00.000Z");
  });

  it("accepts fractional seconds", () => {
    expect(parseSearchDate("2026-10-23T09:30:15.250Z")).toBe("2026-10-23T09:30:15.250Z");
  });

  it.each(["2026-10-23T09:30:00", "10/23/2026", "2026-10-23 09:30Z", "yesterday", ""])(
    "rejects %j",
    (value) => {
      expect(parseSearchDate(value)).toBeUndefined();
    },
  );

  it("rejects an out-of-range month", () => {
    expect(parseSearchDate("2026-13-01")).toBeUndefined();
  });

  it.each(["2026-02-30", "2026-02-30T10:00:00Z", "2026-02-30T10:00:00-04:00", "2026-04-31"])(
    "rejects the impossible calendar date %j",
    (value) => {
      expect(parseSearchDate(value)).toBeUndefined();
    },
  );

  it("accepts a leap day", () => {
    expect(parseSearchDate("2028-02-29")).toBe("2028-02-29T00:00:00.000Z");
  });

  it("describes the accepted shapes", () => {
    expect(INVALID_DATE_HINT).toBe("use an RFC 3339 date-time with an offset, or YYYY-MM-DD.");
  });
});
