import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { buildRoleChain, resolveBaselineFileEntries } from "../cascadingConfigResolver.js";
import type { Config } from "../config.js";
import { t } from "../i18n/t.js";
import { buildVirtualDefaults } from "../instructions.js";
import { logger } from "../logger.js";
import { getLoadedPlugins } from "../plugins-core/state.js";
import { notifyOwnerBatch } from "../slack/ownerDm.js";
import {
  budgetReport,
  describeFinding,
  measureBaselineInstructions,
  measureInlineSchemas,
  resolveInlineBudgets,
  servedEntryJson,
  type InlineBudgets,
  type BaselineInstructionFile,
  type BudgetFinding,
  type InlineToolSchema,
  type SizedEntry,
} from "./inlineBudget.js";
import type { ToolServer } from "./servedToolsCheck.js";

/** Lists a server's tools as served (`tools/list`). */
export type ListServedTools = (server: McpSdkServerConfigWithInstance) => Promise<Tool[]>;

/**
 * The inline tools among `servers` — `clack` and each loaded plugin's inline server (named
 * after the plugin), never a `clack_<group>` or `<plugin>_<group>` server — each with its
 * served `tools/list` entry. A server whose listing fails is left out (reported separately).
 */
export async function collectInlineToolSchemas(
  servers: ToolServer[],
  list: ListServedTools,
): Promise<InlineToolSchema[]> {
  const owners = new Set(["clack", ...getLoadedPlugins().results.map((plugin) => plugin.name)]);
  const schemas: InlineToolSchema[] = [];
  for (const { name, server } of servers) {
    if (!owners.has(name)) continue;
    let tools: Tool[];
    try {
      tools = await list(server);
    } catch {
      continue;
    }
    for (const tool of tools) {
      schemas.push({
        fullName: `mcp__${name}__${tool.name}`,
        owner: name,
        schemaJson: servedEntryJson(tool),
      });
    }
  }
  return schemas;
}

/**
 * The baseline instruction files an owner session loads under `config` (shipped defaults,
 * overrides and plugin inline instructions; no topics), resolved through the cascading
 * resolver as instruction loading does. A plugin-contributed file is owned by its plugin.
 */
export function collectBaselineInstructionFiles(config: Config): BaselineInstructionFile[] {
  const pluginByFilename = new Map<string, string>();
  for (const plugin of getLoadedPlugins().results) {
    for (const instruction of plugin.instructions) {
      pluginByFilename.set(instruction.filename, plugin.name);
    }
  }
  const roleChain = buildRoleChain("owner", config.changesWorkflow?.enabled ?? false);
  return resolveBaselineFileEntries(roleChain, buildVirtualDefaults()).map(
    ({ filename, content }) => ({
      key: filename,
      owner: pluginByFilename.get(filename) ?? "clack",
      bytes: Buffer.byteLength(content, "utf8"),
    }),
  );
}

/** Findings for the inline schemas and the baseline instructions against `budgets`. */
export function inlineBudgetFindings(
  schemas: readonly InlineToolSchema[],
  baseline: readonly BaselineInstructionFile[],
  budgets: InlineBudgets,
): BudgetFinding[] {
  return [
    ...budgetReport(
      measureInlineSchemas(schemas),
      { total: budgets.inlineTotalBytes, perEntry: budgets.inlinePerToolBytes },
      "inline",
    ),
    ...budgetReport(
      measureBaselineInstructions(baseline),
      { total: budgets.baselineInstructionsBytes },
      "baseline",
    ),
  ];
}

function kilobytes(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

function largestLine(entries: readonly SizedEntry[]): string {
  return entries
    .map((entry) => `\`${entry.name}\` (${entry.owner}, ${kilobytes(entry.bytes)} KB)`)
    .join(", ");
}

/** Logs each finding and DMs the owner once about all of them. Best-effort — it never throws. */
export async function reportInlineBudgetFindings(
  findings: readonly BudgetFinding[],
  notify: typeof notifyOwnerBatch = notifyOwnerBatch,
): Promise<void> {
  if (findings.length === 0) return;
  for (const finding of findings) logger.warn(`inline-budget: ${describeFinding(finding)}`);
  await notify(
    findings.map((finding) =>
      finding.kind === "total"
        ? {
            subject: t(
              finding.scope === "inline"
                ? "tools.inline_budget.subject_inline_total"
                : "tools.inline_budget.subject_baseline_total",
            ),
            measured: kilobytes(finding.measured),
            budget: kilobytes(finding.budget),
            largest: largestLine(finding.largest),
          }
        : {
            subject: t("tools.inline_budget.subject_inline_tool"),
            measured: kilobytes(finding.entry.bytes),
            budget: kilobytes(finding.budget),
            largest: largestLine([finding.entry]),
          },
    ),
    {
      titleKey: "tools.inline_budget.dm_title",
      entryKey: "tools.inline_budget.dm_entry",
      footerKey: "tools.inline_budget.dm_footer",
    },
  );
}

/**
 * Measures the inline tool schemas among `servers` and the baseline instructions under
 * `config` against the budgets `config.toolLoading.budgets` resolves to, and reports any
 * overrun in one owner DM.
 */
export async function checkInlineBudget(
  config: Config,
  servers: ToolServer[],
  list: ListServedTools,
): Promise<void> {
  await reportInlineBudgetFindings(
    inlineBudgetFindings(
      await collectInlineToolSchemas(servers, list),
      collectBaselineInstructionFiles(config),
      resolveInlineBudgets(config.toolLoading?.budgets),
    ),
  );
}
