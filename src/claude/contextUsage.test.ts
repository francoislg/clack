import type { Query, SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import {
  aggregateContextUsage,
  captureContextUsage,
  CONTEXT_USAGE_TIMEOUT_MS,
  contextUsageRecords,
  formatBaselineContextLine,
  projectContextUsage,
  type TurnContextUsage,
} from "./contextUsage.js";

vi.mock("../logger.js");

type Report = SDKControlGetContextUsageResponse;
type Category = Report["categories"][number];
type Breakdown = NonNullable<Report["messageBreakdown"]>;

function category(overrides: Partial<Category> & Pick<Category, "name" | "tokens">): Category {
  return { color: "blue", kind: "used", ...overrides };
}

function breakdown(overrides: Partial<Breakdown> = {}): Breakdown {
  return {
    toolCallTokens: 0,
    toolResultTokens: 0,
    attachmentTokens: 0,
    assistantMessageTokens: 0,
    userMessageTokens: 0,
    redirectedContextTokens: 0,
    unattributedTokens: 0,
    toolCallsByType: [],
    attachmentsByType: [],
    ...overrides,
  };
}

function report(overrides: Partial<Report> = {}): Report {
  return {
    categories: [],
    totalTokens: 0,
    maxTokens: 200_000,
    rawMaxTokens: 200_000,
    percentage: 0,
    gridRows: [],
    model: "claude-test",
    memoryFiles: [],
    mcpTools: [],
    agents: [],
    isAutoCompactEnabled: true,
    apiUsage: null,
    ...overrides,
  };
}

function record(
  totalTokens: number,
  toolCalls: TurnContextUsage["toolCalls"] = [],
): TurnContextUsage {
  return { totalTokens, maxTokens: 200_000, categories: [], toolCalls };
}

describe("projectContextUsage", () => {
  it("keeps used and deferred rows with tokens, their ids, and flags deferred rows", () => {
    const projected = projectContextUsage(
      report({
        totalTokens: 50_000,
        maxTokens: 167_000,
        rawMaxTokens: 200_000,
        categories: [
          category({ name: "System prompt", tokens: 3000, id: "system_prompt" }),
          category({ name: "Custom", tokens: 400 }),
          category({
            name: "MCP tools (deferred)",
            tokens: 900,
            kind: "deferred",
            id: "mcp_tools_deferred",
          }),
          category({ name: "Skills", tokens: 0, id: "skills" }),
          category({ name: "Free space", tokens: 100_000, kind: "free", id: "free_space" }),
          category({
            name: "Autocompact buffer",
            tokens: 33_000,
            kind: "buffer",
            id: "autocompact_buffer",
          }),
        ],
        messageBreakdown: breakdown({
          toolCallsByType: [
            { name: "mcp__github__get_file_contents", callTokens: 100, resultTokens: 4000 },
          ],
        }),
      }),
    );
    expect(projected).toEqual({
      totalTokens: 50_000,
      maxTokens: 200_000,
      categories: [
        { name: "System prompt", tokens: 3000, id: "system_prompt" },
        { name: "Custom", tokens: 400 },
        { name: "MCP tools (deferred)", tokens: 900, id: "mcp_tools_deferred", deferred: true },
      ],
      toolCalls: [{ name: "mcp__github__get_file_contents", callTokens: 100, resultTokens: 4000 }],
    });
  });

  it("returns no tool calls without a message breakdown", () => {
    expect(projectContextUsage(report()).toolCalls).toEqual([]);
  });
});

describe("captureContextUsage", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for the summary detail and returns the report", async () => {
    const value = report({ totalTokens: 1234 });
    const getContextUsage = vi.fn<Query["getContextUsage"]>().mockResolvedValue(value);
    await expect(captureContextUsage({ getContextUsage }, "session s1")).resolves.toBe(value);
    expect(getContextUsage).toHaveBeenCalledWith({ detail: "summary" });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("returns undefined and warns when the request rejects", async () => {
    const getContextUsage = vi.fn<Query["getContextUsage"]>().mockRejectedValue(new Error("boom"));
    await expect(captureContextUsage({ getContextUsage }, "session s1")).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      "context-usage: report unavailable (session s1): boom",
    );
  });

  it("returns undefined and warns when the request times out", async () => {
    vi.useFakeTimers();
    const getContextUsage = vi
      .fn<Query["getContextUsage"]>()
      .mockReturnValue(new Promise<Report>(() => undefined));
    const pending = captureContextUsage({ getContextUsage }, "role=member");
    await vi.advanceTimersByTimeAsync(CONTEXT_USAGE_TIMEOUT_MS);
    await expect(pending).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      `context-usage: report unavailable (role=member): timed out after ${CONTEXT_USAGE_TIMEOUT_MS}ms`,
    );
  });
});

describe("contextUsageRecords", () => {
  it("keeps valid assistant records in order and skips the rest", () => {
    const first = record(1000);
    const second = record(2000);
    expect(
      contextUsageRecords([
        { role: "user", contextUsage: record(9) },
        { role: "assistant", contextUsage: first },
        { role: "assistant" },
        { role: "assistant", contextUsage: { totalTokens: "lots" } },
        { role: "assistant", contextUsage: second },
      ]),
    ).toEqual([first, second]);
  });

  it("returns no records for undefined messages", () => {
    expect(contextUsageRecords(undefined)).toEqual([]);
  });
});

describe("aggregateContextUsage", () => {
  it("summarizes peaks and heaviest tools", () => {
    const aggregate = aggregateContextUsage([
      [
        record(90_000),
        record(142_000, [
          { name: "mcp__github__get_file_contents", callTokens: 1000, resultTokens: 40_000 },
        ]),
      ],
      [record(61_000, [{ name: "mcp__google__read_doc", callTokens: 500, resultTokens: 17_500 }])],
    ]);
    expect(aggregate).toEqual({
      sessions: 2,
      peakTokens: 142_000,
      averagePeakTokens: 101_500,
      heaviestTools: [
        { name: "mcp__github__get_file_contents", tokens: 41_000 },
        { name: "mcp__google__read_doc", tokens: 18_000 },
      ],
      summary:
        "peak 142K · avg 102K per session · heaviest tools: get_file_contents 41.0K · read_doc 18.0K",
    });
  });

  it("takes the peak over every record but tools from the last record only", () => {
    const aggregate = aggregateContextUsage([
      [
        record(80_000, [{ name: "Read", callTokens: 10, resultTokens: 90 }]),
        record(50_000, [{ name: "Grep", callTokens: 5, resultTokens: 15 }]),
      ],
    ]);
    expect(aggregate.peakTokens).toBe(80_000);
    expect(aggregate.heaviestTools).toEqual([{ name: "Grep", tokens: 20 }]);
  });

  it("sums tool tokens across sessions and ignores empty sessions", () => {
    const aggregate = aggregateContextUsage([
      [record(10_000, [{ name: "Read", callTokens: 100, resultTokens: 200 }])],
      [],
      [record(20_000, [{ name: "Read", callTokens: 50, resultTokens: 150 }])],
    ]);
    expect(aggregate.sessions).toBe(2);
    expect(aggregate.averagePeakTokens).toBe(15_000);
    expect(aggregate.heaviestTools).toEqual([{ name: "Read", tokens: 500 }]);
  });

  it("caps the heaviest tools at five, ties ordered by name", () => {
    const calls = ["f", "e", "d", "c", "b", "a"].map((name) => ({
      name,
      callTokens: 0,
      resultTokens: name === "f" ? 500 : 100,
    }));
    const aggregate = aggregateContextUsage([[record(1000, calls)]]);
    expect(aggregate.heaviestTools.map((tool) => tool.name)).toEqual(["f", "a", "b", "c", "d"]);
  });

  it("reports no context data for no sessions", () => {
    expect(aggregateContextUsage([])).toEqual({
      sessions: 0,
      peakTokens: 0,
      averagePeakTokens: 0,
      heaviestTools: [],
      summary: "no context data",
    });
  });
});

describe("formatBaselineContextLine", () => {
  it("renders every section, deferred tools and the ten-tool cap", () => {
    const mcpTools: Report["mcpTools"] = Array.from({ length: 11 }, (_, index) => ({
      name: `tool${index}`,
      serverName: "srv",
      tokens: (index + 1) * 10,
    }));
    mcpTools[10] = { ...mcpTools[10], isLoaded: false };
    const line = formatBaselineContextLine(
      "member",
      report({
        totalTokens: 12_345,
        categories: [
          category({ name: "System prompt", tokens: 3000, id: "system_prompt" }),
          category({ name: "Custom", tokens: 400 }),
          category({ name: "Deferred", tokens: 900, kind: "deferred", id: "mcp_tools_deferred" }),
          category({ name: "Skills", tokens: 0, id: "skills" }),
          category({ name: "Free space", tokens: 100_000, kind: "free", id: "free_space" }),
        ],
        mcpTools,
        mcpInstructions: [{ serverName: "github", tokens: 250 }],
        messageBreakdown: breakdown({ attachmentsByType: [{ name: "skill_listing", tokens: 75 }] }),
      }),
    );
    expect(line).toBe(
      "baseline.context role=member total=12345" +
        " | categories: system_prompt=3000, Custom=400, mcp_tools_deferred=900" +
        " | mcp tools: tool10=110 (deferred), tool9=100, tool8=90, tool7=80, tool6=70, tool5=60," +
        " tool4=50, tool3=40, tool2=30, tool1=20" +
        " | mcp instructions: github=250" +
        " | attachments: skill_listing=75",
    );
  });

  it("leaves unloaded tools unmarked when no MCP tools are deferred", () => {
    const line = formatBaselineContextLine(
      "member",
      report({
        totalTokens: 500,
        categories: [category({ name: "MCP tools", tokens: 300, id: "mcp_tools" })],
        mcpTools: [{ name: "tool0", serverName: "srv", tokens: 300, isLoaded: false }],
      }),
    );
    expect(line).toContain(" | mcp tools: tool0=300 | ");
  });

  it("renders empty sections as none", () => {
    expect(formatBaselineContextLine("owner", report({ totalTokens: 5 }))).toBe(
      "baseline.context role=owner total=5 | categories: none | mcp tools: none" +
        " | mcp instructions: none | attachments: none",
    );
  });
});
