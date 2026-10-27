/**
 * Byte budgets for what every session pays up front: the served schemas of the inline tool
 * servers (`clack` and each plugin's inline server) and the baseline instruction files. The
 * served-schemas integration test enforces the defaults below for an owner turn with every gate
 * open and every bundled plugin loaded; the boot check measures the live set against the budgets
 * `config.toolLoading.budgets` resolves to and DMs the owner when either is over.
 */

/** Total served `tools/list` bytes across every inline tool. */
export const INLINE_SCHEMA_TOTAL_BUDGET_BYTES = 80 * 1024;
/** Served `tools/list` bytes of any single inline tool. */
export const INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES = 35 * 1024;
/** Total bytes of the owner role chain's resolved baseline instruction files. */
export const BASELINE_INSTRUCTIONS_BUDGET_BYTES = 35 * 1024;

/** The budgets, in bytes, a check measures against. */
export interface InlineBudgets {
  inlineTotalBytes: number;
  inlinePerToolBytes: number;
  baselineInstructionsBytes: number;
}

/** Configured budgets in KiB (1024 bytes); an absent field keeps its default. */
export interface InlineBudgetsKiB {
  inlineTotalKiB?: number;
  inlinePerToolKiB?: number;
  baselineInstructionsKiB?: number;
}

function kibToBytes(kib: number | undefined, fallback: number): number {
  return kib === undefined ? fallback : kib * 1024;
}

/** Each configured field × 1024, or its default constant when absent. */
export function resolveInlineBudgets(config?: InlineBudgetsKiB): InlineBudgets {
  return {
    inlineTotalBytes: kibToBytes(config?.inlineTotalKiB, INLINE_SCHEMA_TOTAL_BUDGET_BYTES),
    inlinePerToolBytes: kibToBytes(config?.inlinePerToolKiB, INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES),
    baselineInstructionsBytes: kibToBytes(
      config?.baselineInstructionsKiB,
      BASELINE_INSTRUCTIONS_BUDGET_BYTES,
    ),
  };
}

/** How many of the largest contributors a total-budget finding names. */
export const LARGEST_CONTRIBUTORS = 5;

/** One inline tool as served: its full name, its owner, and its `tools/list` entry JSON. */
export interface InlineToolSchema {
  /** `mcp__<server>__<tool>`. */
  fullName: string;
  /** `clack` or the plugin name. */
  owner: string;
  /** JSON of the served `tools/list` entry: name, description and inputSchema. */
  schemaJson: string;
}

/** One resolved baseline instruction file. */
export interface BaselineInstructionFile {
  /** `<role>/<filename>` for a shipped or override file, or the plugin's virtual key. */
  key: string;
  /** `clack` or the plugin name. */
  owner: string;
  bytes: number;
}

export interface SizedEntry {
  name: string;
  owner: string;
  bytes: number;
}

export interface Measurement {
  total: number;
  /** Largest first. */
  entries: SizedEntry[];
}

export interface Budgets {
  total: number;
  /** Ceiling for any single entry; absent → no per-entry check. */
  perEntry?: number;
}

export type BudgetScope = "inline" | "baseline";

export type BudgetFinding =
  | { kind: "total"; scope: BudgetScope; measured: number; budget: number; largest: SizedEntry[] }
  | { kind: "entry"; scope: BudgetScope; entry: SizedEntry; budget: number };

/** The served `tools/list` entry JSON a tool is sized by: name, description and inputSchema. */
export function servedEntryJson(tool: {
  name: string;
  description?: string;
  inputSchema: object;
}): string {
  return JSON.stringify({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  });
}

function measure(entries: SizedEntry[]): Measurement {
  const sorted = [...entries].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return { total: sorted.reduce((sum, entry) => sum + entry.bytes, 0), entries: sorted };
}

/** Sizes each inline tool by the UTF-8 byte length of its served entry JSON. */
export function measureInlineSchemas(tools: readonly InlineToolSchema[]): Measurement {
  return measure(
    tools.map((tool) => ({
      name: tool.fullName,
      owner: tool.owner,
      bytes: Buffer.byteLength(tool.schemaJson, "utf8"),
    })),
  );
}

export function measureBaselineInstructions(
  files: readonly BaselineInstructionFile[],
): Measurement {
  return measure(files.map((file) => ({ name: file.key, owner: file.owner, bytes: file.bytes })));
}

/**
 * Every budget the measurement exceeds: the total (naming the largest contributors) and each
 * entry over the per-entry ceiling. Empty when within budget.
 */
export function budgetReport(
  measurement: Measurement,
  budgets: Budgets,
  scope: BudgetScope,
): BudgetFinding[] {
  const findings: BudgetFinding[] = [];
  if (measurement.total > budgets.total) {
    findings.push({
      kind: "total",
      scope,
      measured: measurement.total,
      budget: budgets.total,
      largest: measurement.entries.slice(0, LARGEST_CONTRIBUTORS),
    });
  }
  const perEntry = budgets.perEntry;
  if (perEntry !== undefined) {
    for (const entry of measurement.entries) {
      if (entry.bytes > perEntry) findings.push({ kind: "entry", scope, entry, budget: perEntry });
    }
  }
  return findings;
}

/** `name (owner, N B)` for each entry, comma-separated. */
export function describeEntries(entries: readonly SizedEntry[]): string {
  return entries.map((entry) => `${entry.name} (${entry.owner}, ${entry.bytes} B)`).join(", ");
}

/** One-line English description of a finding, for logs and test failures. */
export function describeFinding(finding: BudgetFinding): string {
  const label = finding.scope === "inline" ? "inline tool schemas" : "baseline instructions";
  if (finding.kind === "total") {
    return `${label}: ${finding.measured} B over the ${finding.budget} B budget; largest: ${describeEntries(finding.largest)}`;
  }
  return `${label}: ${describeEntries([finding.entry])} is over the ${finding.budget} B per-entry budget`;
}
