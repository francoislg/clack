import { describe, expect, it } from "vitest";
import { defaultReplayWindowMinutes } from "./replayWindowDefault.js";

const NOW = new Date("2026-03-02T12:00:00Z");

describe("defaultReplayWindowMinutes", () => {
  it("caps a weekday-daily schedule at 360", () => {
    expect(defaultReplayWindowMinutes("0 9 * * 1-5", "UTC", false, NOW)).toBe(360);
  });

  it("halves an hourly schedule's gap to 30", () => {
    expect(defaultReplayWindowMinutes("0 * * * *", "UTC", false, NOW)).toBe(30);
  });

  it("caps a weekly schedule at 360", () => {
    expect(defaultReplayWindowMinutes("0 9 * * 1", "UTC", false, NOW)).toBe(360);
  });

  it("uses the shortest gap of an irregular schedule", () => {
    expect(defaultReplayWindowMinutes("0,10 * * * *", "UTC", false, NOW)).toBe(5);
  });

  it("returns 360 for a one-shot job", () => {
    expect(defaultReplayWindowMinutes("* * * * *", "UTC", true, NOW)).toBe(360);
  });

  it("returns 360 for an unparseable expression", () => {
    expect(defaultReplayWindowMinutes("not a cron", "UTC", false, NOW)).toBe(360);
  });
});
