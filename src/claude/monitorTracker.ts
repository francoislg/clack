/**
 * Tracks Monitor tool calls across a run so the consumer knows when to settle it.
 *
 * Until a Monitor task starts, the first `result` with no Monitor call pending ends the run. Once
 * one has started, its events arrive as queued turns after a `result`, so the run must keep
 * reading until no monitor runs and the CLI reports `session_state_changed: idle`, its signal
 * that no queued turn is left. A Monitor call denied before it starts a task changes nothing.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { logger } from "../logger.js";

export interface MonitorTracker {
  /** Feed every SDK message of the run, in order. */
  observe(message: SDKMessage): void;
  hasRunningMonitor(): boolean;
  /** Whether the consumer should stop reading and settle the run after `message` (call after observe(message)). */
  shouldSettle(message: SDKMessage): boolean;
}

const taskStartedZod = z
  .object({ task_id: z.string(), tool_use_id: z.string().optional() })
  .passthrough();
const taskNotificationZod = z
  .object({ task_id: z.string(), tool_use_id: z.string().optional() })
  .passthrough();
const backgroundTasksChangedZod = z
  .object({ tasks: z.array(z.object({ task_id: z.string() }).passthrough()) })
  .passthrough();
const sessionStateChangedZod = z.object({ state: z.string() }).passthrough();

export function createMonitorTracker(): MonitorTracker {
  let monitorStarted = false;
  let resultSeen = false;
  const pending = new Set<string>();
  const running = new Map<string, { seenLive: boolean }>();
  let lastLive = new Set<string>();

  function parseSystem<T>(schema: z.ZodType<T>, subtype: string, message: SDKMessage): T | null {
    const parsed = schema.safeParse(message);
    if (!parsed.success) {
      logger.warn(`Monitor tracker ignored a malformed ${subtype} message`);
      return null;
    }
    return parsed.data;
  }

  function observeSystem(message: SDKMessage & { type: "system" }): void {
    switch (message.subtype) {
      case "task_started": {
        const parsed = parseSystem(taskStartedZod, message.subtype, message);
        if (!parsed || parsed.tool_use_id === undefined || !pending.has(parsed.tool_use_id)) return;
        pending.delete(parsed.tool_use_id);
        running.set(parsed.task_id, { seenLive: lastLive.has(parsed.task_id) });
        monitorStarted = true;
        return;
      }
      case "task_notification": {
        const parsed = parseSystem(taskNotificationZod, message.subtype, message);
        if (!parsed) return;
        running.delete(parsed.task_id);
        if (parsed.tool_use_id !== undefined) pending.delete(parsed.tool_use_id);
        return;
      }
      case "background_tasks_changed": {
        const parsed = parseSystem(backgroundTasksChangedZod, message.subtype, message);
        if (!parsed) return;
        lastLive = new Set(parsed.tasks.map((task) => task.task_id));
        for (const [taskId, entry] of running) {
          if (lastLive.has(taskId)) entry.seenLive = true;
          else if (entry.seenLive) running.delete(taskId);
        }
        return;
      }
      default:
        return;
    }
  }

  function observe(message: SDKMessage): void {
    switch (message.type) {
      case "assistant":
        for (const block of message.message.content) {
          if (block.type === "tool_use" && block.name === "Monitor") {
            pending.add(block.id);
          }
        }
        return;
      case "user": {
        const content = message.message.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (
            block.type === "tool_result" &&
            block.is_error === true &&
            pending.has(block.tool_use_id)
          ) {
            pending.delete(block.tool_use_id);
          }
        }
        return;
      }
      case "result":
        resultSeen = true;
        return;
      case "system":
        observeSystem(message);
        return;
      default:
        return;
    }
  }

  function hasRunningMonitor(): boolean {
    return pending.size > 0 || running.size > 0;
  }

  function shouldSettle(message: SDKMessage): boolean {
    if (message.type === "result") return !monitorStarted && !hasRunningMonitor();
    if (message.type === "system" && message.subtype === "session_state_changed") {
      const parsed = sessionStateChangedZod.safeParse(message);
      if (!parsed.success) {
        logger.warn("Monitor tracker ignored a malformed session_state_changed message");
        return false;
      }
      return parsed.data.state === "idle" && resultSeen && !hasRunningMonitor();
    }
    return false;
  }

  return { observe, hasRunningMonitor, shouldSettle };
}
