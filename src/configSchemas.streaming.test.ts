import { describe, expect, it } from "vitest";
import { streamingZod } from "./configSchemas.js";

const DEFAULT_TASK_CARD = { minToolCalls: 5, openAfterSeconds: 30 };

describe("streamingZod", () => {
  it("returns undefined when absent", () => {
    expect(streamingZod.parse(undefined)).toBeUndefined();
  });

  it("defaults taskCardTransport to stream", () => {
    expect(streamingZod.parse({})).toEqual({
      taskCardTransport: "stream",
      taskCard: DEFAULT_TASK_CARD,
    });
  });

  it("accepts streamThenUpdate", () => {
    expect(streamingZod.parse({ taskCardTransport: "streamThenUpdate" })).toEqual({
      taskCardTransport: "streamThenUpdate",
      taskCard: DEFAULT_TASK_CARD,
    });
  });

  it("rejects an unknown taskCardTransport", () => {
    const result = streamingZod.safeParse({ taskCardTransport: "poll" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      "Config 'streaming.taskCardTransport' must be one of: stream, streamThenUpdate",
    );
  });

  it("rejects an unknown key", () => {
    const result = streamingZod.safeParse({ taskCardTranport: "streamThenUpdate" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe("unrecognized_keys");
  });

  it("rejects a non-object", () => {
    const result = streamingZod.safeParse("stream");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Config 'streaming' must be an object");
  });

  describe("taskCard", () => {
    it("defaults to minToolCalls 5 and openAfterSeconds 30 when absent", () => {
      expect(streamingZod.parse({})?.taskCard).toEqual(DEFAULT_TASK_CARD);
    });

    it("defaults openAfterSeconds when only minToolCalls is set", () => {
      expect(streamingZod.parse({ taskCard: { minToolCalls: 3 } })?.taskCard).toEqual({
        minToolCalls: 3,
        openAfterSeconds: 30,
      });
    });

    it.each([
      { minToolCalls: 1, openAfterSeconds: 5 },
      { minToolCalls: 50, openAfterSeconds: 600 },
    ])("accepts the bounds %o", (taskCard) => {
      expect(streamingZod.parse({ taskCard })?.taskCard).toEqual(taskCard);
    });

    it.each([0, 51, 2.5])("rejects minToolCalls %s", (minToolCalls) => {
      const result = streamingZod.safeParse({ taskCard: { minToolCalls } });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        "Config 'streaming.taskCard.minToolCalls' must be an integer in [1, 50]",
      );
    });

    it.each([4, 601, 2.5])("rejects openAfterSeconds %s", (openAfterSeconds) => {
      const result = streamingZod.safeParse({ taskCard: { openAfterSeconds } });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        "Config 'streaming.taskCard.openAfterSeconds' must be an integer in [5, 600]",
      );
    });

    it("rejects an unknown key", () => {
      const result = streamingZod.safeParse({ taskCard: { minToolCall: 3 } });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.code).toBe("unrecognized_keys");
    });
  });
});
