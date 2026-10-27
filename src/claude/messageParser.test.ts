import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  ClaudeMessageParser,
  detectPlatformError,
  extractToolErrorMessage,
  isResumeMissingError,
  platformLimitMessage,
  redactResult,
} from "./messageParser.js";
import type { StreamEvent } from "../streaming/types.js";
import { scrub, scrubDeep } from "../secretRedaction.js";
import type {
  SDKToolProgressMessage,
  SDKAssistantMessage,
  SDKUserMessage,
  SDKResultSuccess,
  SDKResultError,
  SDKRateLimitEvent,
  SDKRateLimitInfo,
} from "@anthropic-ai/claude-agent-sdk";
import type { UUID } from "node:crypto";

vi.mock("../secretRedaction.js", () => ({ scrub: vi.fn(), scrubDeep: vi.fn() }));

beforeEach(() => {
  vi.mocked(scrub)
    .mockReset()
    .mockImplementation((text) => text);
  vi.mocked(scrubDeep)
    .mockReset()
    .mockImplementation((value) => value);
});

// ---------------------------------------------------------------------------
// Test helpers — factory functions for SDK message types
// ---------------------------------------------------------------------------

const TEST_UUID = "00000000-0000-0000-0000-000000000000" as UUID;
const TEST_SESSION_ID = "test-session";

function toolProgress(fields: { tool_use_id: string; tool_name: string }): SDKToolProgressMessage {
  return {
    type: "tool_progress",
    tool_use_id: fields.tool_use_id,
    tool_name: fields.tool_name,
    parent_tool_use_id: null,
    elapsed_time_seconds: 0,
    uuid: TEST_UUID,
    session_id: TEST_SESSION_ID,
  };
}

function assistantMsg(content: unknown[]): SDKAssistantMessage {
  return {
    type: "assistant",
    message: { content } as SDKAssistantMessage["message"],
    parent_tool_use_id: null,
    uuid: TEST_UUID,
    session_id: TEST_SESSION_ID,
  };
}

function userMsg(content: unknown[]): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content } as SDKUserMessage["message"],
    parent_tool_use_id: null,
    session_id: TEST_SESSION_ID,
  };
}

function resultSuccess(result: string): SDKResultSuccess {
  return {
    type: "result",
    subtype: "success",
    result,
    duration_ms: 0,
    duration_api_ms: 0,
    is_error: false,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: {} as SDKResultSuccess["usage"],
    modelUsage: {},
    permission_denials: [],
    uuid: TEST_UUID,
    session_id: TEST_SESSION_ID,
  };
}

function resultError(
  errors: string[],
  subtype: SDKResultError["subtype"] = "error_during_execution",
): SDKResultError {
  return {
    type: "result",
    subtype,
    errors,
    duration_ms: 0,
    duration_api_ms: 0,
    is_error: true,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: {} as SDKResultError["usage"],
    modelUsage: {},
    permission_denials: [],
    uuid: TEST_UUID,
    session_id: TEST_SESSION_ID,
  };
}

function rateLimitEvent(info: SDKRateLimitInfo): SDKRateLimitEvent {
  return {
    type: "rate_limit_event",
    rate_limit_info: info,
    uuid: TEST_UUID,
    session_id: TEST_SESSION_ID,
  };
}

// ---------------------------------------------------------------------------
// detectPlatformError
// ---------------------------------------------------------------------------
describe("redactResult", () => {
  it("returns [redacted] without computing when the result is declared redacted", () => {
    const compute = vi.fn(() => "secret");
    expect(redactResult({ result: true }, compute)).toBe("[redacted]");
    expect(compute).not.toHaveBeenCalled();
  });

  it("returns the computed value when the result is not declared redacted", () => {
    expect(redactResult({ args: ["value"] }, () => "shown")).toBe("shown");
    expect(redactResult(undefined, () => "shown")).toBe("shown");
  });
});

describe("detectPlatformError", () => {
  it("returns a usage_limit info when text matches rate-limit pattern", () => {
    const text = "Sorry, you've hit your limit for today. Your usage resets 14 hours from now.";
    assert.deepEqual(detectPlatformError(text), { kind: "usage_limit" });
  });

  it("matches case-insensitive variants", () => {
    const text = "You've Hit Your Limit on this plan. Usage Resets 3 hours from now.";
    assert.notEqual(detectPlatformError(text), null);
  });

  it("returns null for unrelated text", () => {
    assert.equal(detectPlatformError("Hello, how can I help?"), null);
  });

  it("returns null for partial match \u2014 only limit phrase", () => {
    assert.equal(detectPlatformError("you've hit your limit"), null);
  });

  it("returns null for partial match \u2014 only reset phrase", () => {
    assert.equal(detectPlatformError("Usage resets 5 hours from now"), null);
  });

  it("returns null for empty string", () => {
    assert.equal(detectPlatformError(""), null);
  });
});

// ---------------------------------------------------------------------------
// platformLimitMessage
// ---------------------------------------------------------------------------
describe("platformLimitMessage", () => {
  it("includes the reset time and window when present", () => {
    const msg = platformLimitMessage({
      kind: "usage_limit",
      resetsAt: 1783105200,
      rateLimitType: "five_hour",
    });
    assert.equal(
      msg,
      "Claude usage limit reached (five_hour) — resets at 2026-07-03T19:00:00.000Z.",
    );
  });

  it("falls back to the generic message without a reset time", () => {
    assert.equal(
      platformLimitMessage({ kind: "usage_limit" }),
      "Claude usage limit reached. The limit resets automatically — please try again later.",
    );
  });
});

// ---------------------------------------------------------------------------
// ClaudeMessageParser — rate_limit_event
// ---------------------------------------------------------------------------
describe("ClaudeMessageParser rate_limit_event handling", () => {
  it("captures a rejected rate_limit_event with resetsAt and rateLimitType", async () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    await parser.process(
      rateLimitEvent({ status: "rejected", resetsAt: 1783105200, rateLimitType: "five_hour" }),
    );
    assert.deepEqual(parser.platformLimit, {
      kind: "usage_limit",
      resetsAt: 1783105200,
      rateLimitType: "five_hour",
    });
  });

  it("ignores allowed and allowed_warning events", async () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    await parser.process(rateLimitEvent({ status: "allowed" }));
    assert.equal(parser.platformLimit, null);
    await parser.process(rateLimitEvent({ status: "allowed_warning", utilization: 90 }));
    assert.equal(parser.platformLimit, null);
  });

  it("clears an earlier rejection when a later event reports allowed", async () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    await parser.process(rateLimitEvent({ status: "rejected", resetsAt: 1783105200 }));
    assert.notEqual(parser.platformLimit, null);
    await parser.process(rateLimitEvent({ status: "allowed" }));
    assert.equal(parser.platformLimit, null);
  });

  it("captures the snapshot of an allowed event (utilization + window), not just rejections", async () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    await parser.process(
      rateLimitEvent({ status: "allowed", utilization: 0.4, rateLimitType: "five_hour" }),
    );
    assert.equal(parser.platformLimit, null);
    assert.deepEqual(parser.rateLimitSnapshot, {
      status: "allowed",
      utilization: 0.4,
      rateLimitType: "five_hour",
    });
  });

  it("captures the snapshot AND sets platformLimit on a rejected event", async () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    await parser.process(
      rateLimitEvent({ status: "rejected", resetsAt: 1783105200, rateLimitType: "seven_day" }),
    );
    assert.notEqual(parser.platformLimit, null);
    assert.equal(parser.rateLimitSnapshot?.status, "rejected");
    assert.equal(parser.rateLimitSnapshot?.rateLimitType, "seven_day");
  });

  it("retains the latest snapshot even when a later allowed event clears the rejection", async () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    await parser.process(rateLimitEvent({ status: "rejected", resetsAt: 1783105200 }));
    await parser.process(
      rateLimitEvent({ status: "allowed", utilization: 0.1, rateLimitType: "five_hour" }),
    );
    assert.equal(parser.platformLimit, null);
    assert.equal(parser.rateLimitSnapshot?.status, "allowed");
    assert.equal(parser.rateLimitSnapshot?.utilization, 0.1);
  });

  it("has a null snapshot until any rate_limit_event is seen", () => {
    const parser = new ClaudeMessageParser(undefined, new Map());
    assert.equal(parser.rateLimitSnapshot, null);
  });
});

// ---------------------------------------------------------------------------
// isResumeMissingError
// ---------------------------------------------------------------------------
describe("isResumeMissingError", () => {
  it("matches the SDK's resume-missing phrasing", () => {
    assert.equal(
      isResumeMissingError(
        "No conversation found with session ID: 639882d6-b817-433e-9dda-ead8d4394657",
      ),
      true,
    );
  });

  it("matches case-insensitively", () => {
    assert.equal(isResumeMissingError("no CONVERSATION found with Session ID: abc"), true);
  });

  it("returns false for unrelated errors", () => {
    assert.equal(isResumeMissingError("API rate limit exceeded"), false);
  });

  it("returns false for empty string", () => {
    assert.equal(isResumeMissingError(""), false);
  });
});

// ---------------------------------------------------------------------------
// extractToolErrorMessage
// ---------------------------------------------------------------------------
describe("extractToolErrorMessage", () => {
  it("returns a short string directly", () => {
    assert.equal(extractToolErrorMessage("file not found"), "file not found");
  });

  it("truncates strings longer than 100 characters", () => {
    const long = "x".repeat(150);
    const result = extractToolErrorMessage(long);
    assert.equal(result, "x".repeat(99) + "\u2026");
  });

  it("returns undefined for empty string", () => {
    assert.equal(extractToolErrorMessage(""), undefined);
  });

  it("returns undefined for whitespace-only string", () => {
    assert.equal(extractToolErrorMessage("   "), undefined);
  });

  it("extracts text from array of text blocks", () => {
    const content = [
      { type: "text", text: "Error:" },
      { type: "text", text: "bad request" },
    ];
    assert.equal(extractToolErrorMessage(content), "Error: bad request");
  });

  it("ignores non-text blocks in array", () => {
    const content = [
      { type: "image", url: "https://example.com" },
      { type: "text", text: "only this" },
    ];
    assert.equal(extractToolErrorMessage(content), "only this");
  });

  it("returns undefined for empty array", () => {
    assert.equal(extractToolErrorMessage([]), undefined);
  });

  it("returns undefined for null", () => {
    assert.equal(extractToolErrorMessage(null), undefined);
  });

  it("returns undefined for undefined", () => {
    assert.equal(extractToolErrorMessage(undefined), undefined);
  });

  it("returns undefined for a number", () => {
    assert.equal(extractToolErrorMessage(42), undefined);
  });

  it("trims whitespace before checking emptiness", () => {
    assert.equal(extractToolErrorMessage("  hello  "), "hello");
  });
});

// ---------------------------------------------------------------------------
// ClaudeMessageParser
// ---------------------------------------------------------------------------
describe("ClaudeMessageParser", () => {
  let events: StreamEvent[];
  let parser: ClaudeMessageParser;

  beforeEach(() => {
    events = [];
    parser = new ClaudeMessageParser((event) => {
      events.push(event);
    }, new Map());
  });

  // ---- tool_progress ----
  describe("tool_progress messages", () => {
    it("emits tool_start on first occurrence of a tool_use_id", async () => {
      await parser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "read_file" }));

      assert.equal(events.length, 1);
      assert.deepEqual(events[0], {
        type: "tool_start",
        taskId: "tu_1",
        toolName: "read_file",
        toolArgs: {},
      });
    });

    it("does not emit duplicate tool_start for the same tool_use_id", async () => {
      await parser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "read_file" }));
      await parser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "read_file" }));

      assert.equal(events.length, 1);
    });

    it("emits separate events for different tool_use_ids", async () => {
      await parser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "read_file" }));
      await parser.process(toolProgress({ tool_use_id: "tu_2", tool_name: "write_file" }));

      assert.equal(events.length, 2);
    });

    it("does not emit when onEvent is not provided", async () => {
      const noCallbackParser = new ClaudeMessageParser(undefined, new Map());
      await assert.doesNotReject(
        noCallbackParser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "read_file" })),
      );
    });
  });

  // ---- assistant messages ----
  describe("assistant messages", () => {
    it("extracts tool_use blocks into parsed.toolUses", async () => {
      const parsed = await parser.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_1",
            name: "read_file",
            input: { path: "/tmp/test.ts" },
          },
        ]),
      );

      assert.equal(parsed.toolUses.length, 1);
      assert.equal(parsed.toolUses[0].name, "read_file");
      assert.deepEqual(parsed.toolUses[0].args, { path: "/tmp/test.ts" });
      assert.equal(parsed.toolUses[0].id, "tu_1");
    });

    it("emits tool_start for tool_use blocks", async () => {
      await parser.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_1",
            name: "search",
            input: { query: "hello" },
          },
        ]),
      );

      assert.equal(events.length, 1);
      assert.deepEqual(events[0], {
        type: "tool_start",
        taskId: "tu_1",
        toolName: "search",
        toolArgs: { query: "hello" },
      });
    });

    it("re-emits tool_start with real args if previously seen via tool_progress", async () => {
      await parser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "search" }));
      assert.equal(events.length, 1);
      assert.deepEqual(events[0].type, "tool_start");
      assert.deepEqual((events[0] as { toolArgs: Record<string, unknown> }).toolArgs, {});

      await parser.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_1",
            name: "search",
            input: { query: "hello" },
          },
        ]),
      );

      assert.equal(events.length, 2);
      assert.deepEqual((events[1] as { toolArgs: Record<string, unknown> }).toolArgs, {
        query: "hello",
      });
    });

    it("does not re-emit tool_start if already seen and args are empty", async () => {
      await parser.process(toolProgress({ tool_use_id: "tu_1", tool_name: "search" }));

      await parser.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_1",
            name: "search",
            input: {},
          },
        ]),
      );

      assert.equal(events.length, 1);
    });

    it("extracts text blocks into parsed.assistantText", async () => {
      const parsed = await parser.process(
        assistantMsg([
          { type: "text", text: "Hello " },
          { type: "text", text: "world" },
        ]),
      );

      assert.equal(parsed.assistantText, "Hello world");
    });

    it("updates lastAssistantText on each assistant message", async () => {
      await parser.process(assistantMsg([{ type: "text", text: "first" }]));
      assert.equal(parser.lastAssistantText, "first");

      await parser.process(assistantMsg([{ type: "text", text: "second" }]));
      assert.equal(parser.lastAssistantText, "second");
    });

    it("handles mixed tool_use and text blocks", async () => {
      const parsed = await parser.process(
        assistantMsg([
          { type: "text", text: "Let me check" },
          {
            type: "tool_use",
            id: "tu_1",
            name: "read_file",
            input: { path: "foo" },
          },
        ]),
      );

      assert.equal(parsed.toolUses.length, 1);
      assert.equal(parsed.assistantText, "Let me check");
    });

    it("handles tool_use with null input", async () => {
      const parsed = await parser.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_1",
            name: "no_args_tool",
            input: null,
          },
        ]),
      );

      assert.equal(parsed.toolUses.length, 1);
      assert.deepEqual(parsed.toolUses[0].args, {});
    });

    it("handles empty content array", async () => {
      const parsed = await parser.process(assistantMsg([]));

      assert.deepEqual(parsed.toolUses, []);
      assert.equal(parsed.assistantText, "");
    });
  });

  // ---- user messages (tool_result) ----
  describe("user messages", () => {
    it("emits tool_end for tool_result blocks", async () => {
      await parser.process(
        userMsg([
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            is_error: false,
          },
        ]),
      );

      assert.equal(events.length, 1);
      assert.deepEqual(events[0], {
        type: "tool_end",
        taskId: "tu_1",
        error: false,
        errorMessage: undefined,
      });
    });

    it("emits tool_end with error flag and message for error results", async () => {
      await parser.process(
        userMsg([
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            is_error: true,
            content: "Permission denied",
          },
        ]),
      );

      assert.equal(events.length, 1);
      assert.deepEqual(events[0], {
        type: "tool_end",
        taskId: "tu_1",
        error: true,
        errorMessage: "Permission denied",
      });
    });

    it("does not extract error message when is_error is false", async () => {
      await parser.process(
        userMsg([
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            is_error: false,
            content: "some output",
          },
        ]),
      );

      assert.equal(events.length, 1);
      assert.equal((events[0] as { errorMessage?: string }).errorMessage, undefined);
    });

    it("ignores non-tool_result blocks", async () => {
      await parser.process(
        userMsg([
          { type: "text", text: "follow up" },
          { type: "tool_result", tool_use_id: "tu_1", is_error: false },
        ]),
      );

      assert.equal(events.length, 1);
    });
  });

  // ---- result messages ----
  describe("result messages", () => {
    it("captures success result", async () => {
      await parser.process(resultSuccess("All done"));

      assert.deepEqual(parser.result, {
        success: true,
        text: "All done",
      });
    });

    it("captures success result with empty result text", async () => {
      await parser.process(resultSuccess(""));

      assert.deepEqual(parser.result, {
        success: true,
        text: "",
      });
    });

    it("captures error result with error messages", async () => {
      await parser.process(resultError(["timeout", "rate limit"]));

      assert.deepEqual(parser.result, {
        success: false,
        text: "",
        error: "timeout, rate limit",
      });
    });

    it("names the subtype for an error result with an empty errors array", async () => {
      await parser.process(resultError([]));

      assert.deepEqual(parser.result, {
        success: false,
        text: "",
        error: "error_during_execution",
      });
    });

    it("result starts as null", () => {
      assert.equal(parser.result, null);
    });

    it("threads usage onto the result when the message carries it", async () => {
      const msg = resultSuccess("done");
      msg.total_cost_usd = 0.5;
      msg.usage = {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 0,
      } as SDKResultSuccess["usage"];
      await parser.process(msg);
      assert.deepEqual(parser.result?.usage, {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 5,
        cacheCreationTokens: 0,
        costUsd: 0.5,
      });
    });

    it("omits usage when the message carries none", async () => {
      await parser.process(resultSuccess("done"));
      assert.equal(parser.result?.usage, undefined);
      assert.equal("usage" in (parser.result ?? {}), false);
    });
  });

  // ---- return value shape ----
  describe("return value", () => {
    it("returns empty parsed message for tool_progress", async () => {
      const parsed = await parser.process(
        toolProgress({ tool_use_id: "tu_1", tool_name: "read_file" }),
      );
      assert.deepEqual(parsed, { toolUses: [], assistantText: null, completedToolCalls: [] });
    });
  });

  describe("completedToolCalls", () => {
    it("pairs a tool_result with its prior tool_use and emits a completed record", async () => {
      await parser.process(
        assistantMsg([
          { type: "tool_use", id: "tu_1", name: "Read", input: { path: "/tmp/f.ts" } },
        ]),
      );

      const parsed = await parser.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_1", content: "hello world" }]),
      );

      assert.equal(parsed.completedToolCalls.length, 1);
      const rec = parsed.completedToolCalls[0];
      assert.equal(rec.tool, "Read");
      assert.deepEqual(rec.args, { path: "/tmp/f.ts" });
      assert.deepEqual(rec.result, { content: "hello world" });
    });

    it("records an error outcome when is_error is true", async () => {
      await parser.process(
        assistantMsg([{ type: "tool_use", id: "tu_2", name: "Bash", input: { command: "ls" } }]),
      );

      const parsed = await parser.process(
        userMsg([
          {
            type: "tool_result",
            tool_use_id: "tu_2",
            content: "command failed",
            is_error: true,
          },
        ]),
      );

      assert.equal(parsed.completedToolCalls.length, 1);
      assert.deepEqual(parsed.completedToolCalls[0].result, { error: "command failed" });
    });

    it("normalizes array content (e.g., MCP tool text blocks) into a string", async () => {
      await parser.process(
        assistantMsg([
          { type: "tool_use", id: "tu_3", name: "mcp__trivia__submit_answers", input: { n: 1 } },
        ]),
      );

      const parsed = await parser.process(
        userMsg([
          {
            type: "tool_result",
            tool_use_id: "tu_3",
            content: [
              { type: "text", text: "line 1" },
              { type: "text", text: "line 2" },
            ],
          },
        ]),
      );

      assert.equal(parsed.completedToolCalls.length, 1);
      assert.deepEqual(parsed.completedToolCalls[0].result, { content: "line 1\nline 2" });
    });

    it("emits nothing for a tool_result whose tool_use was never seen", async () => {
      const parsed = await parser.process(
        userMsg([{ type: "tool_result", tool_use_id: "unknown_id", content: "x" }]),
      );
      assert.equal(parsed.completedToolCalls.length, 0);
    });

    it("handles multiple tool_uses in one assistant message, paired across messages", async () => {
      await parser.process(
        assistantMsg([
          { type: "tool_use", id: "tu_a", name: "Read", input: { path: "a.ts" } },
          { type: "tool_use", id: "tu_b", name: "Grep", input: { pattern: "foo" } },
        ]),
      );

      const parsedA = await parser.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_a", content: "contents-a" }]),
      );
      const parsedB = await parser.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_b", content: "match-b" }]),
      );

      assert.equal(parsedA.completedToolCalls.length, 1);
      assert.equal(parsedA.completedToolCalls[0].tool, "Read");
      assert.deepEqual(parsedA.completedToolCalls[0].result, { content: "contents-a" });

      assert.equal(parsedB.completedToolCalls.length, 1);
      assert.equal(parsedB.completedToolCalls[0].tool, "Grep");
      assert.deepEqual(parsedB.completedToolCalls[0].result, { content: "match-b" });
    });

    it("truncates results larger than the size cap with an elision marker", async () => {
      const big = "x".repeat(150_000);
      await parser.process(
        assistantMsg([{ type: "tool_use", id: "tu_big", name: "BigTool", input: {} }]),
      );

      const parsed = await parser.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_big", content: big }]),
      );

      assert.equal(parsed.completedToolCalls.length, 1);
      const result = parsed.completedToolCalls[0].result as { content: string };
      assert.ok(
        result.content.length < big.length,
        "result content should be shorter than original",
      );
      assert.match(result.content, /truncated/);
    });
  });

  describe("connection-gated calls", () => {
    it("stamps connection: true on a call to a connection-gated tool only", async () => {
      const stamping = new ClaudeMessageParser(
        undefined,
        new Map(),
        new Set(["mcp__google__read_doc"]),
      );
      await stamping.process(
        assistantMsg([
          { type: "tool_use", id: "tu_doc", name: "mcp__google__read_doc", input: { doc: "d" } },
          { type: "tool_use", id: "tu_log", name: "mcp__clack__git_log", input: {} },
        ]),
      );

      const parsed = await stamping.process(
        userMsg([
          { type: "tool_result", tool_use_id: "tu_doc", content: "text" },
          { type: "tool_result", tool_use_id: "tu_log", content: "log" },
        ]),
      );

      assert.equal(parsed.completedToolCalls[0].connection, true);
      assert.equal("connection" in parsed.completedToolCalls[1], false);
    });
  });

  describe("connection-bound MCP server calls", () => {
    async function recordCalls(
      servers: ReadonlyMap<string, { redactResults: boolean }>,
      toolNames: string[],
    ) {
      const parser = new ClaudeMessageParser(undefined, new Map(), new Set(), servers);
      await parser.process(
        assistantMsg(
          toolNames.map((name, i) => ({ type: "tool_use", id: `tu_${i}`, name, input: {} })),
        ),
      );
      const parsed = await parser.process(
        userMsg(
          toolNames.map((_, i) => ({
            type: "tool_result",
            tool_use_id: `tu_${i}`,
            content: "issue body",
          })),
        ),
      );
      return parsed.completedToolCalls;
    }

    it("tags a call to the server's tool and records its result as [redacted]", async () => {
      const [call] = await recordCalls(new Map([["acme", { redactResults: true }]]), [
        "mcp__acme__get_issue",
      ]);

      assert.equal(call.connection, true);
      assert.deepEqual(call.result, { content: "[redacted]" });
    });

    it("tags the call but keeps the result when the server opts out of redaction", async () => {
      const [call] = await recordCalls(new Map([["acme", { redactResults: false }]]), [
        "mcp__acme__get_issue",
      ]);

      assert.equal(call.connection, true);
      assert.deepEqual(call.result, { content: "issue body" });
    });

    it("leaves a server whose name only starts with a mapped server's name untouched", async () => {
      const [call] = await recordCalls(new Map([["acme", { redactResults: true }]]), [
        "mcp__acmex__get_issue",
      ]);

      assert.equal("connection" in call, false);
      assert.deepEqual(call.result, { content: "issue body" });
    });

    it("emits tool_start with no args for the server's tool, keeping other tools' args", async () => {
      const events: StreamEvent[] = [];
      const parser = new ClaudeMessageParser(
        (event) => {
          events.push(event);
        },
        new Map(),
        new Set(),
        new Map([["acme", { redactResults: true }]]),
      );
      await parser.process(
        assistantMsg([
          { type: "tool_use", id: "tu_1", name: "mcp__acme__search", input: { query: "secret" } },
          { type: "tool_use", id: "tu_2", name: "search", input: { query: "hello" } },
        ]),
      );

      assert.deepEqual(
        events.filter((e) => e.type === "tool_start"),
        [
          { type: "tool_start", taskId: "tu_1", toolName: "mcp__acme__search", toolArgs: {} },
          { type: "tool_start", taskId: "tu_2", toolName: "search", toolArgs: { query: "hello" } },
        ],
      );
    });

    it("leaves calls to servers not in the map untouched", async () => {
      const [call] = await recordCalls(new Map([["acme", { redactResults: true }]]), [
        "mcp__other__get_issue",
      ]);

      assert.equal("connection" in call, false);
      assert.deepEqual(call.result, { content: "issue body" });
    });
  });

  describe("redaction", () => {
    const SECRET = "tok_parserTestSecret_0123456789abcdef";

    function replaceSecret(text: string): string {
      return text.replaceAll(SECRET, "[redacted]");
    }

    beforeEach(() => {
      vi.mocked(scrub).mockImplementation(replaceSecret);
      vi.mocked(scrubDeep).mockImplementation((value) =>
        JSON.parse(replaceSecret(JSON.stringify(value))),
      );
    });

    it("stores [redacted] for each declared arg, whatever its content", async () => {
      const redacting = new ClaudeMessageParser(
        undefined,
        new Map([["mcp__clack_admin__admin_set_env", { args: ["value"] }]]),
      );
      await redacting.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_env",
            name: "mcp__clack_admin__admin_set_env",
            input: { key: "API_KEY", value: "short" },
          },
        ]),
      );

      const parsed = await redacting.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_env", content: "ok" }]),
      );

      assert.deepEqual(parsed.completedToolCalls[0].args, { key: "API_KEY", value: "[redacted]" });
      assert.deepEqual(parsed.completedToolCalls[0].result, { content: "ok" });
    });

    it("stores [redacted] for the whole result when the tool declares it", async () => {
      const redacting = new ClaudeMessageParser(
        undefined,
        new Map([["mcp__clack_admin__admin_read_file", { result: true }]]),
      );
      await redacting.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_read",
            name: "mcp__clack_admin__admin_read_file",
            input: { path: "config.json" },
          },
        ]),
      );

      const parsed = await redacting.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_read", content: '{"a":1}' }]),
      );

      assert.deepEqual(parsed.completedToolCalls[0].args, { path: "config.json" });
      assert.deepEqual(parsed.completedToolCalls[0].result, { content: "[redacted]" });
    });

    it("scrubs undeclared args and results through scrubDeep and scrub", async () => {
      const input = { header: `Bearer ${SECRET}`, nested: { list: [SECRET] } };
      await parser.process(
        assistantMsg([{ type: "tool_use", id: "tu_s", name: "mcp__ext__call", input }]),
      );

      const parsed = await parser.process(
        userMsg([
          {
            type: "tool_result",
            tool_use_id: "tu_s",
            content: `failed with ${SECRET}`,
            is_error: true,
          },
        ]),
      );

      expect(scrubDeep).toHaveBeenCalledWith(input);
      expect(scrub).toHaveBeenCalledWith(`failed with ${SECRET}`);
      const record = parsed.completedToolCalls[0];
      assert.deepEqual(record.args, {
        header: "Bearer [redacted]",
        nested: { list: ["[redacted]"] },
      });
      assert.deepEqual(record.result, { error: "failed with [redacted]" });
      const end = events.find((e) => e.type === "tool_end");
      assert.ok(end?.type === "tool_end");
      assert.equal(end.errorMessage, "failed with [redacted]");
    });

    it("emits scrubbed tool_start args with declared args replaced", async () => {
      const redacting = new ClaudeMessageParser(
        (e) => {
          events.push(e);
        },
        new Map([["mcp__clack_admin__admin_set_env", { args: ["value"] }]]),
      );

      await redacting.process(
        assistantMsg([
          {
            type: "tool_use",
            id: "tu_env",
            name: "mcp__clack_admin__admin_set_env",
            input: { key: `K_${SECRET}`, value: "plain" },
          },
        ]),
      );

      const start = events.find((e) => e.type === "tool_start");
      assert.ok(start?.type === "tool_start");
      assert.deepEqual(start.toolArgs, { key: "K_[redacted]", value: "[redacted]" });
    });

    it("scrubs the real args re-emitted after a tool_progress start", async () => {
      await parser.process(toolProgress({ tool_use_id: "tu_p", tool_name: "mcp__ext__call" }));
      await parser.process(
        assistantMsg([
          { type: "tool_use", id: "tu_p", name: "mcp__ext__call", input: { token: SECRET } },
        ]),
      );

      const starts = events.filter((e) => e.type === "tool_start");
      const last = starts[starts.length - 1];
      assert.ok(last?.type === "tool_start");
      assert.deepEqual(last.toolArgs, { token: "[redacted]" });
    });

    it("shows [redacted] as the task-card error of a tool declaring a redacted result", async () => {
      const redacting = new ClaudeMessageParser(
        (e) => {
          events.push(e);
        },
        new Map([["mcp__clack_admin__admin_read_file", { result: true }]]),
      );
      await redacting.process(
        assistantMsg([
          { type: "tool_use", id: "tu_r", name: "mcp__clack_admin__admin_read_file", input: {} },
        ]),
      );

      await redacting.process(
        userMsg([
          { type: "tool_result", tool_use_id: "tu_r", content: "file body", is_error: true },
        ]),
      );

      const end = events.find((e) => e.type === "tool_end");
      assert.ok(end?.type === "tool_end");
      assert.equal(end.errorMessage, "[redacted]");
      expect(scrub).not.toHaveBeenCalledWith("file body");
    });

    it("scrubs the full tool error before the truncation cut", () => {
      const prefix = "e".repeat(85);
      const message = `${prefix}${SECRET}${"z".repeat(50)}`;

      const shown = extractToolErrorMessage(message);

      expect(scrub).toHaveBeenCalledWith(message);
      assert.ok(shown !== undefined);
      assert.ok(shown.startsWith(`${prefix}[redacted]`), shown);
    });

    it("scrubs the full recorded result before the truncation cut", async () => {
      await parser.process(
        assistantMsg([{ type: "tool_use", id: "tu_cut", name: "BigTool", input: {} }]),
      );
      const big = `${"x".repeat(100_000 - 10)}${SECRET}${"y".repeat(100)}`;

      const parsed = await parser.process(
        userMsg([{ type: "tool_result", tool_use_id: "tu_cut", content: big }]),
      );

      expect(scrub).toHaveBeenCalledWith(big);
      const result = parsed.completedToolCalls[0].result as { content: string };
      assert.ok(result.content.includes("[redacted]"));
    });
  });
});
