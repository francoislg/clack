import type { SDKMessage, SDKRateLimitInfo, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { truncate } from "../text.js";
import type { StreamEvent } from "../streaming/types.js";
import type { ToolCallRecord, ToolRedaction } from "../tools/types.js";
import { scrub, scrubDeep } from "../secretRedaction.js";
import { resultOutcome } from "./resultOutcome.js";
import { readResultUsage, type SessionUsage } from "./usage.js";

export interface ToolUseInfo {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ParsedMessage {
  toolUses: ToolUseInfo[];
  assistantText: string | null;
  /**
   * Tool calls whose `tool_result` arrived during this message, paired with the matching
   * `tool_use` args from an earlier message. One entry per completed call. Populated for ALL
   * tools the SDK dispatches (built-ins, clack MCP, plugin MCP, external MCP).
   */
  completedToolCalls: ToolCallRecord[];
}

export interface ParsedResult {
  success: boolean;
  text: string;
  error?: string;
  /** Token + cost usage for the run, from the `result` message. Absent when the SDK reported none. */
  usage?: SessionUsage;
}

/**
 * Typed platform-limit condition. Produced either from the SDK's structured
 * `rate_limit_event` (carries the exact reset epoch) or from text-based
 * detection of the limit message (no reset time available).
 */
export interface PlatformLimitInfo {
  kind: "usage_limit";
  /** Epoch seconds when the limit lifts. Absent when only text detection matched. */
  resetsAt?: number;
  /** SDK rate-limit window, e.g. "five_hour", "seven_day". */
  rateLimitType?: string;
}

/**
 * Detect known Claude platform error messages that arrive as "successful" text
 * (e.g. rate limits, quota exhaustion). These bypass the SDK's error handling
 * and look like normal assistant output. Fallback for when no structured
 * `rate_limit_event` was seen on the stream.
 */
export function detectPlatformError(text: string): PlatformLimitInfo | null {
  if (/you've\s+hit\s+your\s+limit/i.test(text) && /resets?\s+\d{1,2}/i.test(text)) {
    return { kind: "usage_limit" };
  }
  return null;
}

/**
 * Internal (logs, session errors[], error reports) English description of a
 * platform limit. User-facing Slack rendering goes through t() in blocks.ts.
 */
export function platformLimitMessage(info: PlatformLimitInfo): string {
  if (info.resetsAt) {
    const iso = new Date(info.resetsAt * 1000).toISOString();
    const type = info.rateLimitType ? ` (${info.rateLimitType})` : "";
    return `Claude usage limit reached${type} — resets at ${iso}.`;
  }
  return "Claude usage limit reached. The limit resets automatically — please try again later.";
}

/**
 * True when the text is the SDK's "the session ID you asked to resume doesn't exist"
 * error. Surfaces both as a yielded non-success `result` message and (rarely) as a
 * thrown error message.
 */
export function isResumeMissingError(errorText: string): boolean {
  return /No conversation found with session ID/i.test(errorText);
}

/**
 * Extract a short error message from a tool_result block's content field.
 * Returns undefined if content is empty or not extractable.
 */
export function extractToolErrorMessage(content: unknown): string | undefined {
  const MAX_LENGTH = 100;
  let text: string | undefined;

  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block && typeof block === "object" && "text" in block && typeof block.text === "string") {
        parts.push(block.text);
      }
    }
    text = parts.join(" ");
  }

  if (!text || !text.trim()) return undefined;
  text = scrub(text.trim());
  return truncate(text, MAX_LENGTH);
}

/**
 * Stateful parser for SDK messages that emits StreamEvents and extracts
 * structured tool/text info. Used by both askClaude (query mode) and
 * runClaude (worker mode) to ensure identical tool event handling.
 */
interface PendingToolUse {
  name: string;
  args: ToolUseInfo["args"];
  startedAt: number;
}

interface ToolResultTextBlock {
  type: "text";
  text: string;
}

interface ToolResultOtherBlock {
  type: string;
  text?: string;
}

type ToolResultContent = string | Array<ToolResultTextBlock | ToolResultOtherBlock>;

type ToolResultBlock = Extract<
  Exclude<SDKUserMessage["message"]["content"], string>[number],
  { type: "tool_result" }
>;

// Cap per-record serialized size so image blocks or large binary tool_results don't bloat
// session files. Text results routinely exceed 10k; tool_call recorder is for debugging shape,
// not preserving every byte. 100k is generous for text, aggressive enough to skip binaries.
const TOOL_RESULT_MAX_CHARS = 100_000;

/**
 * Normalize a tool_result block's content field into a string for record storage.
 * tool_result content can be a plain string or an array of content blocks (text/image).
 * Truncates to TOOL_RESULT_MAX_CHARS to avoid bloating session files on large/binary results.
 */
function stringifyToolResultContent(content: ToolResultContent | null | undefined): string {
  if (content == null) return "";
  const raw = scrub(typeof content === "string" ? content : joinContentBlocks(content));
  if (raw.length <= TOOL_RESULT_MAX_CHARS) return raw;
  return `${raw.slice(0, TOOL_RESULT_MAX_CHARS)}… [truncated — ${raw.length - TOOL_RESULT_MAX_CHARS} chars elided]`;
}

function joinContentBlocks(blocks: Array<ToolResultTextBlock | ToolResultOtherBlock>): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block && typeof block === "object" && "text" in block && typeof block.text === "string") {
      parts.push(block.text);
    } else {
      parts.push(JSON.stringify(block));
    }
  }
  return parts.join("\n");
}

export const REDACTED = "[redacted]";

/** Scrubbed deep copy of tool args with every declared redacted arg replaced by `[redacted]`. */
export function redactArgs(
  args: ToolUseInfo["args"],
  redaction: ToolRedaction | undefined,
): ToolUseInfo["args"] {
  const scrubbed = scrubDeep({ ...args });
  for (const key of redaction?.args ?? []) {
    if (key in scrubbed) scrubbed[key] = REDACTED;
  }
  return scrubbed;
}

/** `[redacted]` when the redaction declares its result redacted; otherwise the computed value. */
export function redactResult<T>(
  redaction: ToolRedaction | undefined,
  compute: () => T,
): T | typeof REDACTED {
  return redaction?.result ? REDACTED : compute();
}

export class ClaudeMessageParser {
  private emittedToolIds = new Set<string>();
  private _lastAssistantText = "";
  private _result: ParsedResult | null = null;
  private _platformLimit: PlatformLimitInfo | null = null;
  private _rateLimitSnapshot: SDKRateLimitInfo | null = null;
  private onEvent?: (event: StreamEvent) => void | Promise<void>;
  private pendingToolUses = new Map<string, PendingToolUse>();
  private toolRedactions: ReadonlyMap<string, ToolRedaction>;
  private connectionTools: ReadonlySet<string>;
  private connectionServers: ReadonlyMap<string, { redactResults: boolean }>;

  /**
   * @param toolRedactions Declared redactions keyed by full tool name; applied to the
   *   recorded `completedToolCalls` and to the task-card `tool_start` args and `tool_end` error.
   * @param connectionTools Full names of the turn's connection-gated tools; their recorded
   *   calls carry `connection: true`.
   * @param connectionServers Connection-bound external MCP servers keyed by server name; calls
   *   to their `mcp__<server>__<tool>` tools carry `connection: true`, and their results are
   *   recorded as `[redacted]` when the server's `redactResults` is true.
   */
  constructor(
    onEvent: ((event: StreamEvent) => void | Promise<void>) | undefined,
    toolRedactions: ReadonlyMap<string, ToolRedaction>,
    connectionTools: ReadonlySet<string> = new Set(),
    connectionServers: ReadonlyMap<string, { redactResults: boolean }> = new Map(),
  ) {
    this.onEvent = onEvent;
    this.toolRedactions = toolRedactions;
    this.connectionTools = connectionTools;
    this.connectionServers = connectionServers;
  }

  /** The connection-bound server whose `mcp__<server>__` prefix the tool name carries, if any. */
  private connectionServerFor(toolName: string): { redactResults: boolean } | undefined {
    if (!toolName.startsWith("mcp__")) return undefined;
    const separator = toolName.indexOf("__", "mcp__".length);
    if (separator === -1) return undefined;
    return this.connectionServers.get(toolName.slice("mcp__".length, separator));
  }

  /** The tool's declared redaction, with its result redacted when its connection server says so. */
  private redactionFor(toolName: string): ToolRedaction | undefined {
    const declared = this.toolRedactions.get(toolName);
    return this.connectionServerFor(toolName)?.redactResults
      ? { ...declared, result: true }
      : declared;
  }

  get lastAssistantText(): string {
    return this._lastAssistantText;
  }

  get result(): ParsedResult | null {
    return this._result;
  }

  /** Set when the stream's most recent rate_limit_event reported status "rejected". */
  get platformLimit(): PlatformLimitInfo | null {
    return this._platformLimit;
  }

  /**
   * The stream's most recent rate_limit_event payload, regardless of status. Carries the window
   * utilization + reset time for the Home Tab usage panel; null until any such event is seen.
   */
  get rateLimitSnapshot(): SDKRateLimitInfo | null {
    return this._rateLimitSnapshot;
  }

  async process(message: SDKMessage): Promise<ParsedMessage> {
    const parsed: ParsedMessage = { toolUses: [], assistantText: null, completedToolCalls: [] };

    // rate_limit_event — "most recent event wins": a later "allowed" clears an earlier rejection
    if (message.type === "rate_limit_event") {
      const info = message.rate_limit_info;
      this._rateLimitSnapshot = info;
      this._platformLimit =
        info.status === "rejected"
          ? { kind: "usage_limit", resetsAt: info.resetsAt, rateLimitType: info.rateLimitType }
          : null;
    }

    // 1. tool_progress — emit tool_start early with empty args if not already seen
    if (message.type === "tool_progress" && this.onEvent) {
      const { tool_use_id: toolUseId, tool_name: toolName } = message;
      if (toolUseId && !this.emittedToolIds.has(toolUseId)) {
        this.emittedToolIds.add(toolUseId);
        await this.onEvent({ type: "tool_start", taskId: toolUseId, toolName, toolArgs: {} });
      }
    }

    // 2. assistant — extract tool_use blocks and text blocks
    if (message.type === "assistant") {
      const content = message.message.content;
      this._lastAssistantText = "";
      for (const block of content) {
        if (block.type === "tool_use") {
          const toolName = block.name || "unknown";
          const toolArgs =
            typeof block.input === "object" && block.input !== null
              ? (block.input as Record<string, unknown>)
              : {};
          const taskId = block.id;

          parsed.toolUses.push({ id: taskId, name: toolName, args: toolArgs });
          if (taskId) {
            this.pendingToolUses.set(taskId, {
              name: toolName,
              args: toolArgs,
              startedAt: Date.now(),
            });
          }

          if (this.onEvent && taskId) {
            const shownArgs = this.connectionServerFor(toolName)
              ? {}
              : redactArgs(toolArgs, this.toolRedactions.get(toolName));
            if (!this.emittedToolIds.has(taskId)) {
              this.emittedToolIds.add(taskId);
              await this.onEvent({ type: "tool_start", taskId, toolName, toolArgs: shownArgs });
            } else if (Object.keys(toolArgs).length > 0) {
              // Already emitted from tool_progress with empty args — re-emit with real args
              await this.onEvent({ type: "tool_start", taskId, toolName, toolArgs: shownArgs });
            }
          }
        } else if ("text" in block && typeof block.text === "string" && block.text) {
          this._lastAssistantText += block.text;
        }
      }
      parsed.assistantText = this._lastAssistantText;
    }

    // 3. user — extract tool_result blocks, pair with pending tool_use, emit tool_end
    if (message.type === "user") {
      const content = message.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block === "object" && block.type === "tool_result") {
            await this.recordToolResultBlock(block, parsed.completedToolCalls);
          }
        }
      }
    }

    // 4. result — capture into _result
    if (message.type === "result") {
      const outcome = resultOutcome(message);
      this._result = outcome.ok
        ? { success: true, text: outcome.text }
        : { success: false, text: "", error: outcome.error };
      const usage = readResultUsage(message);
      if (usage) this._result.usage = usage;
    }

    return parsed;
  }

  private async recordToolResultBlock(
    block: ToolResultBlock,
    completedToolCalls: ToolCallRecord[],
  ): Promise<void> {
    const isError = block.is_error === true;
    const pending = this.pendingToolUses.get(block.tool_use_id);
    const redaction = pending ? this.redactionFor(pending.name) : undefined;
    if (pending) {
      this.pendingToolUses.delete(block.tool_use_id);
      const resultText = redactResult(redaction, () =>
        stringifyToolResultContent(block.content as ToolResultContent | null | undefined),
      );
      completedToolCalls.push({
        tool: pending.name,
        args: redactArgs(pending.args, redaction),
        result: isError ? { error: resultText } : { content: resultText },
        timestamp: pending.startedAt,
        ...((this.connectionTools.has(pending.name) || this.connectionServerFor(pending.name)) && {
          connection: true as const,
        }),
      });
    }

    if (!this.onEvent) return;
    const errorMessage = isError
      ? redactResult(redaction, () => extractToolErrorMessage(block.content))
      : undefined;
    await this.onEvent({
      type: "tool_end",
      taskId: block.tool_use_id,
      error: isError,
      errorMessage,
    });
  }
}
