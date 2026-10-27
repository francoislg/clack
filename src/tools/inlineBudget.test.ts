import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  BASELINE_INSTRUCTIONS_BUDGET_BYTES,
  budgetReport,
  describeFinding,
  INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES,
  INLINE_SCHEMA_TOTAL_BUDGET_BYTES,
  measureBaselineInstructions,
  measureInlineSchemas,
  resolveInlineBudgets,
  servedEntryJson,
  type InlineToolSchema,
} from "./inlineBudget.js";

function inlineTool(fullName: string, owner: string, bytes: number): InlineToolSchema {
  return { fullName, owner, schemaJson: "x".repeat(bytes) };
}

describe("resolveInlineBudgets", () => {
  const defaults = {
    inlineTotalBytes: INLINE_SCHEMA_TOTAL_BUDGET_BYTES,
    inlinePerToolBytes: INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES,
    baselineInstructionsBytes: BASELINE_INSTRUCTIONS_BUDGET_BYTES,
  };

  it("returns the defaults when the config is absent", () => {
    assert.deepEqual(resolveInlineBudgets(undefined), defaults);
  });

  it("returns the defaults when every field is absent", () => {
    assert.deepEqual(resolveInlineBudgets({}), defaults);
  });

  it("converts each configured field from KiB to bytes", () => {
    assert.deepEqual(
      resolveInlineBudgets({
        inlineTotalKiB: 60,
        inlinePerToolKiB: 20,
        baselineInstructionsKiB: 1,
      }),
      { inlineTotalBytes: 61440, inlinePerToolBytes: 20480, baselineInstructionsBytes: 1024 },
    );
  });

  it("keeps the default for each absent field", () => {
    assert.deepEqual(resolveInlineBudgets({ inlinePerToolKiB: 10 }), {
      ...defaults,
      inlinePerToolBytes: 10240,
    });
  });
});

describe("servedEntryJson", () => {
  it("serializes the name, description and input schema", () => {
    assert.equal(
      servedEntryJson({ name: "t", description: "d", inputSchema: { type: "object" } }),
      '{"name":"t","description":"d","inputSchema":{"type":"object"}}',
    );
  });
});

describe("measureInlineSchemas", () => {
  it("sizes each tool by the UTF-8 bytes of its entry and sorts largest first", () => {
    const measurement = measureInlineSchemas([
      inlineTool("mcp__clack__a", "clack", 10),
      { fullName: "mcp__trivia__b", owner: "trivia", schemaJson: "é".repeat(20) },
    ]);

    assert.deepEqual(measurement, {
      total: 50,
      entries: [
        { name: "mcp__trivia__b", owner: "trivia", bytes: 40 },
        { name: "mcp__clack__a", owner: "clack", bytes: 10 },
      ],
    });
  });
});

describe("measureBaselineInstructions", () => {
  it("totals the files and sorts largest first", () => {
    const measurement = measureBaselineInstructions([
      { key: "identity.md", owner: "clack", bytes: 5 },
      { key: "trivia__trivia-check.md", owner: "trivia", bytes: 7 },
    ]);

    assert.deepEqual(measurement, {
      total: 12,
      entries: [
        { name: "trivia__trivia-check.md", owner: "trivia", bytes: 7 },
        { name: "identity.md", owner: "clack", bytes: 5 },
      ],
    });
  });
});

describe("budgetReport", () => {
  it("reports nothing within budget", () => {
    const measurement = measureInlineSchemas([inlineTool("mcp__clack__a", "clack", 10)]);

    assert.deepEqual(budgetReport(measurement, { total: 10, perEntry: 10 }, "inline"), []);
  });

  it("trips on a large dummy inline tool, naming the total and the top five with owners", () => {
    const tools = [
      inlineTool("mcp__huge__dump", "huge", INLINE_SCHEMA_TOTAL_BUDGET_BYTES),
      ...Array.from({ length: 6 }, (_, i) => inlineTool(`mcp__clack__t${i}`, "clack", 100 - i)),
    ];

    const findings = budgetReport(
      measureInlineSchemas(tools),
      { total: INLINE_SCHEMA_TOTAL_BUDGET_BYTES, perEntry: INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES },
      "inline",
    );

    const largest = [
      { name: "mcp__huge__dump", owner: "huge", bytes: INLINE_SCHEMA_TOTAL_BUDGET_BYTES },
      ...[0, 1, 2, 3].map((i) => ({ name: `mcp__clack__t${i}`, owner: "clack", bytes: 100 - i })),
    ];
    assert.deepEqual(findings, [
      {
        kind: "total",
        scope: "inline",
        measured: INLINE_SCHEMA_TOTAL_BUDGET_BYTES + 585,
        budget: INLINE_SCHEMA_TOTAL_BUDGET_BYTES,
        largest,
      },
      {
        kind: "entry",
        scope: "inline",
        entry: largest[0],
        budget: INLINE_SCHEMA_PER_TOOL_BUDGET_BYTES,
      },
    ]);
  });

  it("skips the per-entry check when no per-entry budget is given", () => {
    const measurement = measureBaselineInstructions([{ key: "a.md", owner: "clack", bytes: 50 }]);

    assert.deepEqual(budgetReport(measurement, { total: 100 }, "baseline"), []);
  });
});

describe("describeFinding", () => {
  it("names the total, the budget and the largest entries with their owners", () => {
    assert.equal(
      describeFinding({
        kind: "total",
        scope: "baseline",
        measured: 200,
        budget: 100,
        largest: [{ name: "x.md", owner: "trivia", bytes: 150 }],
      }),
      "baseline instructions: 200 B over the 100 B budget; largest: x.md (trivia, 150 B)",
    );
  });

  it("names the entry over the per-entry budget", () => {
    assert.equal(
      describeFinding({
        kind: "entry",
        scope: "inline",
        entry: { name: "mcp__p__t", owner: "p", bytes: 9 },
        budget: 5,
      }),
      "inline tool schemas: mcp__p__t (p, 9 B) is over the 5 B per-entry budget",
    );
  });
});
