import { describe, it, expect, vi, beforeEach } from "vitest";
import { projectCronRun } from "./cronRunProjection.js";
import { slackLink } from "../../slack/logContext.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";

vi.mock("../../slack/logContext.js", () => ({ slackLink: vi.fn() }));

describe("projectCronRun", () => {
  let client: ReturnType<typeof createSlackClientMock>;

  beforeEach(() => {
    client = createSlackClientMock();
    vi.mocked(slackLink).mockReset().mockResolvedValue(" <https://slack/link|msg> ");
  });

  it("projects executedAt and status, omitting absent optional fields", async () => {
    const row = await projectCronRun(
      { channel: "C1" },
      { executedAt: "2026-03-02T09:00:00.000Z", status: "success" },
      client,
    );

    expect(row).toEqual({ executedAt: "2026-03-02T09:00:00.000Z", status: "success" });
    expect(slackLink).not.toHaveBeenCalled();
  });

  it("carries missedSlot, missedCount and replayOf when present", async () => {
    const row = await projectCronRun(
      { channel: "C1" },
      {
        executedAt: "2026-03-02T10:00:00.000Z",
        status: "missed",
        missedSlot: "2026-03-02T09:00:00.000Z",
        missedCount: 3,
        replayOf: "2026-03-01T09:00:00.000Z",
      },
      client,
    );

    expect(row).toEqual({
      executedAt: "2026-03-02T10:00:00.000Z",
      status: "missed",
      missedSlot: "2026-03-02T09:00:00.000Z",
      missedCount: 3,
      replayOf: "2026-03-01T09:00:00.000Z",
    });
  });

  it("adds the trimmed slackLink result as link when the run has a responseTs and the job a channel", async () => {
    const row = await projectCronRun(
      { channel: "C1" },
      { executedAt: "2026-03-02T09:00:00.000Z", status: "success", responseTs: "123.456" },
      client,
    );

    expect(slackLink).toHaveBeenCalledWith(client, "C1", "123.456");
    expect(row.link).toBe("<https://slack/link|msg>");
  });

  it("omits link for a channelless job", async () => {
    const row = await projectCronRun(
      {},
      { executedAt: "2026-03-02T09:00:00.000Z", status: "success", responseTs: "123.456" },
      client,
    );

    expect(slackLink).not.toHaveBeenCalled();
    expect(row).not.toHaveProperty("link");
  });

  it("omits link and keeps the row when the link lookup fails", async () => {
    vi.mocked(slackLink).mockRejectedValue(new Error("channel_not_found"));

    const row = await projectCronRun(
      { channel: "C1" },
      { executedAt: "2026-03-02T09:00:00.000Z", status: "success", responseTs: "123.456" },
      client,
    );

    expect(row).toEqual({ executedAt: "2026-03-02T09:00:00.000Z", status: "success" });
  });
});
