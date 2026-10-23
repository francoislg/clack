import { describe, expect, it } from "vitest";
import { freeSlots, mergeIntervals, type Interval } from "./freeTime.js";

const at = (iso: string): number => Date.parse(iso);
const span = (start: string, end: string): Interval => ({ start: at(start), end: at(end) });
const TZ = "America/Toronto";

describe("mergeIntervals", () => {
  it("merges overlapping intervals and sorts them", () => {
    expect(
      mergeIntervals([
        { start: 50, end: 60 },
        { start: 0, end: 10 },
        { start: 5, end: 20 },
      ]),
    ).toEqual([
      { start: 0, end: 20 },
      { start: 50, end: 60 },
    ]);
  });

  it("merges touching intervals", () => {
    expect(
      mergeIntervals([
        { start: 10, end: 20 },
        { start: 0, end: 10 },
      ]),
    ).toEqual([{ start: 0, end: 20 }]);
  });

  it("does not mutate its input", () => {
    const input = [
      { start: 0, end: 10 },
      { start: 5, end: 15 },
    ];
    mergeIntervals(input);
    expect(input[0]).toEqual({ start: 0, end: 10 });
  });
});

describe("freeSlots", () => {
  it("handles a busy block at the window edge", () => {
    const window = span("2026-10-23T00:00:00Z", "2026-10-23T10:00:00Z");
    const busy = [span("2026-10-22T22:00:00Z", "2026-10-23T02:00:00Z")];
    expect(freeSlots(busy, window, 30, { timeZone: TZ, anyTime: true })).toEqual([
      span("2026-10-23T02:00:00Z", "2026-10-23T10:00:00Z"),
    ]);
  });

  it("clips to 09:00-17:00 local in summer (EDT)", () => {
    const window = span("2026-07-15T00:00:00Z", "2026-07-16T00:00:00Z");
    expect(freeSlots([], window, 30, { timeZone: TZ, anyTime: false })).toEqual([
      span("2026-07-15T13:00:00Z", "2026-07-15T21:00:00Z"),
    ]);
  });

  it("clips to 09:00-17:00 local in winter (EST)", () => {
    const window = span("2026-01-14T00:00:00Z", "2026-01-15T00:00:00Z");
    expect(freeSlots([], window, 30, { timeZone: TZ, anyTime: false })).toEqual([
      span("2026-01-14T14:00:00Z", "2026-01-14T22:00:00Z"),
    ]);
  });

  it("gives correct local bounds around the November DST change", () => {
    const window = span("2026-10-30T04:00:00Z", "2026-11-03T05:00:00Z");
    expect(freeSlots([], window, 30, { timeZone: TZ, anyTime: false })).toEqual([
      span("2026-10-30T13:00:00Z", "2026-10-30T21:00:00Z"),
      span("2026-11-02T14:00:00Z", "2026-11-02T22:00:00Z"),
    ]);
  });

  it("drops weekends", () => {
    const window = span("2026-10-24T04:00:00Z", "2026-10-26T04:00:00Z");
    expect(freeSlots([], window, 30, { timeZone: TZ, anyTime: false })).toEqual([]);
  });

  it("keeps nights and weekends with anyTime", () => {
    const window = span("2026-10-24T04:00:00Z", "2026-10-26T04:00:00Z");
    expect(freeSlots([], window, 30, { timeZone: TZ, anyTime: true })).toEqual([window]);
  });

  it("subtracts busy time inside working hours", () => {
    const window = span("2026-10-23T04:00:00Z", "2026-10-24T04:00:00Z");
    const busy = [span("2026-10-23T15:00:00Z", "2026-10-23T16:00:00Z")];
    expect(freeSlots(busy, window, 30, { timeZone: TZ, anyTime: false })).toEqual([
      span("2026-10-23T13:00:00Z", "2026-10-23T15:00:00Z"),
      span("2026-10-23T16:00:00Z", "2026-10-23T21:00:00Z"),
    ]);
  });

  it("drops slots shorter than the duration", () => {
    const window = span("2026-10-23T13:00:00Z", "2026-10-23T21:00:00Z");
    const busy = [
      span("2026-10-23T13:20:00Z", "2026-10-23T15:00:00Z"),
      span("2026-10-23T15:30:00Z", "2026-10-23T21:00:00Z"),
    ];
    expect(freeSlots(busy, window, 30, { timeZone: TZ, anyTime: false })).toEqual([
      span("2026-10-23T15:00:00Z", "2026-10-23T15:30:00Z"),
    ]);
  });
});
