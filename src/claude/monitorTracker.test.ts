import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SDKAssistantMessage,
  SDKBackgroundTasksChangedMessage,
  SDKResultSuccess,
  SDKSessionStateChangedMessage,
  SDKTaskNotificationMessage,
  SDKTaskStartedMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import { createMonitorTracker, type MonitorTracker } from "./monitorTracker.js";

vi.mock("../logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), startup: vi.fn() },
}));

const UUID = "00000000-0000-0000-0000-000000000000";
const SESSION = "session-1";

function toolUse(id: string, name: string): SDKAssistantMessage {
  return stub<SDKAssistantMessage>({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input: {} }] },
  });
}

function errorResult(toolUseId: string): SDKUserMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, is_error: true, content: "failed" }],
    },
    parent_tool_use_id: null,
  };
}

function result(): SDKResultSuccess {
  return stub<SDKResultSuccess>({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ok",
  });
}

function taskStarted(taskId: string, toolUseId: string): SDKTaskStartedMessage {
  return {
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: toolUseId,
    description: "watch",
    uuid: UUID,
    session_id: SESSION,
  };
}

function taskNotification(taskId: string, toolUseId: string): SDKTaskNotificationMessage {
  return {
    type: "system",
    subtype: "task_notification",
    task_id: taskId,
    tool_use_id: toolUseId,
    status: "completed",
    output_file: "out.txt",
    summary: "done",
    uuid: UUID,
    session_id: SESSION,
  };
}

function liveTasks(...taskIds: string[]): SDKBackgroundTasksChangedMessage {
  return {
    type: "system",
    subtype: "background_tasks_changed",
    tasks: taskIds.map((task_id) => ({ task_id, task_type: "monitor", description: "watch" })),
    uuid: UUID,
    session_id: SESSION,
  };
}

function sessionState(
  state: SDKSessionStateChangedMessage["state"],
): SDKSessionStateChangedMessage {
  return {
    type: "system",
    subtype: "session_state_changed",
    state,
    uuid: UUID,
    session_id: SESSION,
  };
}

describe("createMonitorTracker", () => {
  let tracker: MonitorTracker;

  beforeEach(() => {
    tracker = createMonitorTracker();
  });

  it("counts a Monitor call as running before its task starts", () => {
    tracker.observe(toolUse("tu1", "Monitor"));
    expect(tracker.hasRunningMonitor()).toBe(true);
  });

  it("ends a monitor on its task_notification", () => {
    tracker.observe(toolUse("tu1", "Monitor"));
    tracker.observe(taskStarted("t1", "tu1"));
    expect(tracker.hasRunningMonitor()).toBe(true);
    tracker.observe(taskNotification("t1", "tu1"));
    expect(tracker.hasRunningMonitor()).toBe(false);
  });

  it("ends a monitor when a live set without it follows one that had it", () => {
    tracker.observe(toolUse("tu1", "Monitor"));
    tracker.observe(taskStarted("t1", "tu1"));
    tracker.observe(liveTasks("t1"));
    expect(tracker.hasRunningMonitor()).toBe(true);
    tracker.observe(liveTasks());
    expect(tracker.hasRunningMonitor()).toBe(false);
  });

  it("keeps a monitor never seen live when a live set without it arrives", () => {
    tracker.observe(toolUse("tu1", "Monitor"));
    tracker.observe(taskStarted("t1", "tu1"));
    tracker.observe(liveTasks("other"));
    expect(tracker.hasRunningMonitor()).toBe(true);
  });

  it("drops a pending Monitor call whose tool_result errored", () => {
    tracker.observe(toolUse("tu1", "Monitor"));
    tracker.observe(errorResult("tu1"));
    expect(tracker.hasRunningMonitor()).toBe(false);
  });

  it("never counts a task started by another tool call", () => {
    tracker.observe(toolUse("bash1", "Bash"));
    tracker.observe(taskStarted("t1", "bash1"));
    expect(tracker.hasRunningMonitor()).toBe(false);
  });

  it("ignores a malformed task_started and warns", () => {
    tracker.observe(toolUse("tu1", "Monitor"));
    tracker.observe(
      stub<SDKTaskStartedMessage>({ type: "system", subtype: "task_started", tool_use_id: "tu1" }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "Monitor tracker ignored a malformed task_started message",
    );
    tracker.observe(taskNotification("t1", "other"));
    expect(tracker.hasRunningMonitor()).toBe(true);
  });

  describe("shouldSettle", () => {
    it("settles on the first result when no Monitor was called", () => {
      const message = result();
      tracker.observe(message);
      expect(tracker.shouldSettle(message)).toBe(true);
    });

    it("does not settle on a result while a Monitor call waits for its task", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      const message = result();
      tracker.observe(message);
      expect(tracker.shouldSettle(message)).toBe(false);
    });

    it("does not settle on a result once a monitor task started, even after it ended", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      tracker.observe(taskStarted("t1", "tu1"));
      tracker.observe(taskNotification("t1", "tu1"));
      const message = result();
      tracker.observe(message);
      expect(tracker.shouldSettle(message)).toBe(false);
    });

    it("settles on the result right after a denied Monitor call", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      tracker.observe(errorResult("tu1"));
      const message = result();
      tracker.observe(message);
      expect(tracker.shouldSettle(message)).toBe(true);
    });

    it("waits on idle until both of two concurrent monitors end", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      tracker.observe(toolUse("tu2", "Monitor"));
      tracker.observe(taskStarted("t1", "tu1"));
      tracker.observe(taskStarted("t2", "tu2"));
      tracker.observe(result());
      tracker.observe(taskNotification("t1", "tu1"));
      expect(tracker.hasRunningMonitor()).toBe(true);
      const firstIdle = sessionState("idle");
      tracker.observe(firstIdle);
      expect(tracker.shouldSettle(firstIdle)).toBe(false);
      tracker.observe(taskNotification("t2", "tu2"));
      const secondIdle = sessionState("idle");
      tracker.observe(secondIdle);
      expect(tracker.shouldSettle(secondIdle)).toBe(true);
    });

    it("warns and does not settle on a malformed session state", () => {
      const message = stub<SDKSessionStateChangedMessage>({
        type: "system",
        subtype: "session_state_changed",
      });
      expect(tracker.shouldSettle(message)).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(
        "Monitor tracker ignored a malformed session_state_changed message",
      );
    });

    it("settles on idle after a result once the last monitor ended", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      tracker.observe(taskStarted("t1", "tu1"));
      tracker.observe(result());
      tracker.observe(taskNotification("t1", "tu1"));
      const idle = sessionState("idle");
      tracker.observe(idle);
      expect(tracker.shouldSettle(idle)).toBe(true);
    });

    it("does not settle on idle while a monitor runs", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      tracker.observe(taskStarted("t1", "tu1"));
      tracker.observe(result());
      const idle = sessionState("idle");
      tracker.observe(idle);
      expect(tracker.shouldSettle(idle)).toBe(false);
    });

    it("does not settle on a running session state", () => {
      tracker.observe(toolUse("tu1", "Monitor"));
      tracker.observe(result());
      tracker.observe(taskNotification("t1", "tu1"));
      const running = sessionState("running");
      tracker.observe(running);
      expect(tracker.shouldSettle(running)).toBe(false);
    });
  });
});
