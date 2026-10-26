import { describe, it, expect } from "vitest";
import { slackDate, slackTime } from "./slackDate.js";

const d = new Date("2026-03-04T05:06:07.890Z");
const epoch = Math.floor(d.getTime() / 1000);

describe("slackDate", () => {
  it("renders a date-and-time token with the ISO fallback", () => {
    expect(slackDate(d)).toBe(
      `<!date^${epoch}^{date_short_pretty} at {time}|2026-03-04T05:06:07.890Z>`,
    );
  });
});

describe("slackTime", () => {
  it("renders a time-only token with the ISO fallback", () => {
    expect(slackTime(d)).toBe(`<!date^${epoch}^{time}|2026-03-04T05:06:07.890Z>`);
  });
});
