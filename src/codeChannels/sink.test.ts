import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { getToolLabel } from "../streaming/toolLabels.js";
import type { StreamEvent } from "../streaming/types.js";
import { logger } from "../logger.js";
import { recordCodeChannelMilestone, recordCodeChannelStep } from "./stepBuffers.js";
import { createCodeChannelSink } from "./sink.js";

vi.mock("./stepBuffers.js", () => ({
  recordCodeChannelStep: vi.fn(),
  recordCodeChannelMilestone: vi.fn(),
}));

let getToolLabelMock: Mock<typeof getToolLabel>;

function start(taskId: string, toolName: string): Extract<StreamEvent, { type: "tool_start" }> {
  return { type: "tool_start", taskId, toolName, toolArgs: { id: taskId } };
}

describe("createCodeChannelSink", () => {
  beforeEach(() => {
    getToolLabelMock = vi.fn<typeof getToolLabel>();
    vi.mocked(recordCodeChannelStep).mockReset();
    vi.mocked(recordCodeChannelMilestone).mockReset();
  });

  it("is a silent streamer", async () => {
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone: vi.fn(),
    });
    await expect(sink.start()).resolves.toBe(true);
    await expect(sink.stop()).resolves.toBeUndefined();
    expect(sink.getMessageTs()).toBeUndefined();
    expect(sink.getAllMessageTss()).toEqual([]);
    expect(sink.hasFailed).toBe(false);
    expect(sink.isUncommitted).toBe(false);
  });

  it("records each tool's label for its channel", () => {
    getToolLabelMock.mockReturnValue("step label");
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone: vi.fn(),
    });
    sink.handleEvent(start("t1", "read_file"));

    expect(getToolLabelMock).toHaveBeenCalledWith("read_file", { id: "t1" });
    expect(recordCodeChannelStep).toHaveBeenCalledWith("C1", "step label");
  });

  it("does not record a null label", () => {
    getToolLabelMock.mockReturnValue(null);
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone: vi.fn(),
    });
    sink.handleEvent(start("t1", "unknown_tool"));
    expect(recordCodeChannelStep).not.toHaveBeenCalled();
  });

  it.each(["report_status", "mcp__clack__report_status"])(
    "calls onMilestone once when %s ends",
    (toolName) => {
      getToolLabelMock.mockReturnValue(null);
      const onMilestone = vi.fn();
      const sink = createCodeChannelSink({
        channelId: "C1",
        toolLabel: getToolLabelMock,
        onMilestone,
      });
      sink.handleEvent(start("t1", toolName));
      expect(onMilestone).not.toHaveBeenCalled();
      sink.handleEvent({ type: "tool_end", taskId: "t1" });
      expect(onMilestone).toHaveBeenCalledTimes(1);
      sink.handleEvent({ type: "tool_end", taskId: "t1" });
      expect(onMilestone).toHaveBeenCalledTimes(1);
    },
  );

  it("does not call onMilestone for other tools", () => {
    getToolLabelMock.mockReturnValue(null);
    const onMilestone = vi.fn();
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone,
    });
    sink.handleEvent(start("t1", "read_file"));
    sink.handleEvent({ type: "tool_end", taskId: "t1" });
    sink.handleEvent({ type: "tool_end", taskId: "unknown" });
    expect(onMilestone).not.toHaveBeenCalled();
  });

  it("logs a rejected onMilestone without throwing", async () => {
    getToolLabelMock.mockReturnValue(null);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const error = new Error("boom");
    const onMilestone = vi.fn().mockRejectedValue(error);
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone,
    });
    sink.handleEvent(start("t1", "report_status"));
    expect(() => sink.handleEvent({ type: "tool_end", taskId: "t1" })).not.toThrow();
    await setImmediate();
    expect(warn).toHaveBeenCalledWith(expect.any(String), error);
  });

  it("ignores text events", () => {
    const onMilestone = vi.fn();
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone,
    });
    sink.handleEvent({ type: "text", text: "hello" });
    expect(getToolLabelMock).not.toHaveBeenCalled();
    expect(onMilestone).not.toHaveBeenCalled();
    expect(recordCodeChannelStep).not.toHaveBeenCalled();
  });

  it.each(["report_status", "mcp__clack__report_status"])(
    "records the %s message as a milestone for its channel",
    (toolName) => {
      getToolLabelMock.mockReturnValue(null);
      const sink = createCodeChannelSink({
        channelId: "C1",
        toolLabel: getToolLabelMock,
        onMilestone: vi.fn(),
      });
      sink.handleEvent({
        type: "tool_start",
        taskId: "t1",
        toolName,
        toolArgs: { message: "milestone 1" },
      });
      expect(recordCodeChannelMilestone).toHaveBeenCalledWith("C1", "milestone 1");
    },
  );

  it("ignores a non-string report_status message and other tools' messages", () => {
    getToolLabelMock.mockReturnValue(null);
    const sink = createCodeChannelSink({
      channelId: "C1",
      toolLabel: getToolLabelMock,
      onMilestone: vi.fn(),
    });
    sink.handleEvent({
      type: "tool_start",
      taskId: "t1",
      toolName: "report_status",
      toolArgs: { message: 42 },
    });
    sink.handleEvent({
      type: "tool_start",
      taskId: "t2",
      toolName: "read_file",
      toolArgs: { message: "not a milestone" },
    });
    expect(recordCodeChannelMilestone).not.toHaveBeenCalled();
  });
});
