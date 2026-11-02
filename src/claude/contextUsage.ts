/**
 * The CLI's context usage report (`Query.getContextUsage`): the per-turn record stored on
 * assistant messages, its aggregate over sessions, and the startup smoke's log line.
 */
import type { Query, SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { errorMessage, withTimeout } from "../errors.js";
import { logger } from "../logger.js";
import { parseMcpToolName } from "../tools/mcpToolName.js";
import { formatTokenCount } from "./usage.js";

/** The per-turn context usage record persisted on an assistant message. */
export const turnContextUsageZod = z.object({
  totalTokens: z.number(),
  maxTokens: z.number(),
  categories: z.array(
    z.object({
      name: z.string(),
      tokens: z.number(),
      id: z.string().optional(),
      deferred: z.boolean().optional(),
    }),
  ),
  toolCalls: z.array(
    z.object({ name: z.string(), callTokens: z.number(), resultTokens: z.number() }),
  ),
});

/** One turn's context usage, as stored. */
export type TurnContextUsage = z.infer<typeof turnContextUsageZod>;

type ContextCategory = SDKControlGetContextUsageResponse["categories"][number];

function isOccupyingCategory(row: ContextCategory): boolean {
  return (row.kind === "used" || row.kind === "deferred") && row.tokens > 0;
}

/** Reduce the CLI's report to the record stored on an assistant message. */
export function projectContextUsage(report: SDKControlGetContextUsageResponse): TurnContextUsage {
  return {
    totalTokens: report.totalTokens,
    // The window the report's `percentage` is measured against, not the report's `maxTokens`.
    maxTokens: report.rawMaxTokens,
    categories: report.categories.filter(isOccupyingCategory).map((row) => ({
      name: row.name,
      tokens: row.tokens,
      ...(row.id !== undefined ? { id: row.id } : {}),
      ...(row.kind === "deferred" ? { deferred: true } : {}),
    })),
    toolCalls: (report.messageBreakdown?.toolCallsByType ?? []).map((call) => ({
      name: call.name,
      callTokens: call.callTokens,
      resultTokens: call.resultTokens,
    })),
  };
}

/** How long to wait for the CLI's context usage report before giving up. */
export const CONTEXT_USAGE_TIMEOUT_MS = 2000;

/** Ask the CLI for its context usage summary; `undefined` on failure or timeout, with a warning naming `label`. */
export async function captureContextUsage(
  query: Pick<Query, "getContextUsage">,
  label: string,
  timeoutMs = CONTEXT_USAGE_TIMEOUT_MS,
): Promise<SDKControlGetContextUsageResponse | undefined> {
  try {
    return await withTimeout(
      query.getContextUsage({ detail: "summary" }),
      timeoutMs,
      `timed out after ${timeoutMs}ms`,
    );
  } catch (error) {
    logger.warn(`context-usage: report unavailable (${label}): ${errorMessage(error)}`);
    return undefined;
  }
}

/** The valid context usage records on a session's assistant messages, in order. */
export function contextUsageRecords(
  messages: readonly { role: string; contextUsage?: unknown }[] | undefined,
): TurnContextUsage[] {
  const records: TurnContextUsage[] = [];
  for (const message of messages ?? []) {
    if (message.role !== "assistant" || message.contextUsage === undefined) continue;
    const parsed = turnContextUsageZod.safeParse(message.contextUsage);
    if (parsed.success) records.push(parsed.data);
  }
  return records;
}

/** How many tools the aggregate lists as heaviest. */
export const HEAVIEST_TOOLS = 5;

/** How many MCP tools the startup smoke's `baseline.context` line lists, largest first. */
export const BASELINE_MCP_TOOLS_SHOWN = 10;

/** One tool's context tokens summed across sessions. */
export interface ContextToolTotal {
  name: string;
  tokens: number;
}

/** Context usage aggregated over sessions, with a one-line summary. */
export interface ContextAggregate {
  sessions: number;
  peakTokens: number;
  averagePeakTokens: number;
  heaviestTools: ContextToolTotal[];
  summary: string;
}

function shortToolName(name: string): string {
  return parseMcpToolName(name)?.tool ?? name;
}

/** Aggregate per-session records: peaks over every record, tool totals from each last record. */
export function aggregateContextUsage(
  sessions: readonly (readonly TurnContextUsage[])[],
): ContextAggregate {
  const peaks: number[] = [];
  const toolTotals = new Map<string, number>();
  for (const records of sessions) {
    const last = records.at(-1);
    if (last === undefined) continue;
    peaks.push(Math.max(...records.map((record) => record.totalTokens)));
    for (const call of last.toolCalls) {
      toolTotals.set(
        call.name,
        (toolTotals.get(call.name) ?? 0) + call.callTokens + call.resultTokens,
      );
    }
  }
  const count = peaks.length;
  const peakTokens = count === 0 ? 0 : Math.max(...peaks);
  const averagePeakTokens =
    count === 0 ? 0 : Math.round(peaks.reduce((sum, peak) => sum + peak, 0) / count);
  const heaviestTools = [...toolTotals]
    .map(([name, tokens]) => ({ name, tokens }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name))
    .slice(0, HEAVIEST_TOOLS);
  let summary = "no context data";
  if (count > 0) {
    summary = `peak ${formatTokenCount(peakTokens)} · avg ${formatTokenCount(averagePeakTokens)} per session`;
    if (heaviestTools.length > 0) {
      summary += ` · heaviest tools: ${heaviestTools
        .map((tool) => `${shortToolName(tool.name)} ${formatTokenCount(tool.tokens)}`)
        .join(" · ")}`;
    }
  }
  return { sessions: count, peakTokens, averagePeakTokens, heaviestTools, summary };
}

function joinSection(items: string[]): string {
  return items.length === 0 ? "none" : items.join(", ");
}

/** The startup smoke's one-line breakdown of a role's baseline context. */
export function formatBaselineContextLine(
  tier: string,
  report: SDKControlGetContextUsageResponse,
): string {
  const categories = report.categories
    .filter(isOccupyingCategory)
    .map((row) => `${row.id ?? row.name}=${row.tokens}`);
  // isLoaded is false for every tool not loaded through ToolSearch, even when the CLI
  // sends all schemas (ENABLE_TOOL_SEARCH=auto below its threshold); only a non-empty
  // mcp_tools_deferred row means the unloaded tools were actually held back.
  const toolsDeferred = report.categories.some(
    (row) => row.id === "mcp_tools_deferred" && row.tokens > 0,
  );
  const mcpTools = [...report.mcpTools]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, BASELINE_MCP_TOOLS_SHOWN)
    .map(
      (t) => `${t.name}=${t.tokens}${toolsDeferred && t.isLoaded === false ? " (deferred)" : ""}`,
    );
  const mcpInstructions = (report.mcpInstructions ?? []).map((s) => `${s.serverName}=${s.tokens}`);
  const attachments = (report.messageBreakdown?.attachmentsByType ?? []).map(
    (a) => `${a.name}=${a.tokens}`,
  );
  return [
    `baseline.context role=${tier} total=${report.totalTokens}`,
    `categories: ${joinSection(categories)}`,
    `mcp tools: ${joinSection(mcpTools)}`,
    `mcp instructions: ${joinSection(mcpInstructions)}`,
    `attachments: ${joinSection(attachments)}`,
  ].join(" | ");
}
