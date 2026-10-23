import { describe, it, expect } from "vitest";
import { formatDeployPlan, planDeploy, type DeployPlanInput } from "./plan.js";

const base = (overrides: Partial<DeployPlanInput> = {}): DeployPlanInput => ({
  name: "notes",
  commit: "abc123",
  entrySha256: "f00d",
  vmEntrySha256: null,
  vmRecord: null,
  vmConfigText: undefined,
  redeploy: false,
  ...overrides,
});

const okPlan = (input: DeployPlanInput) => {
  const plan = planDeploy(input);
  if (!plan.ok) throw new Error(plan.error);
  return plan;
};

const record = (commit: string) => ({
  commit,
  entrySha256: "old",
  deployedAt: "2026-01-01T00:00:00.000Z",
});

describe("planDeploy", () => {
  it("targets the plugin's folder", () => {
    const plan = okPlan(base());
    expect(plan.targetPath).toBe("data/plugins/notes/index.js");
    expect(plan.recordPath).toBe("data/plugins/notes/.deployed.json");
  });

  it("creates when the VM has no entry file", () => {
    expect(okPlan(base()).mode).toBe("create");
  });

  it("replaces when the VM has an entry file", () => {
    expect(okPlan(base({ vmEntrySha256: "beef" })).mode).toBe("replace");
  });

  it("refuses the commit already deployed", () => {
    const plan = planDeploy(base({ vmEntrySha256: "f00d", vmRecord: record("abc123") }));
    expect(plan).toEqual({ ok: false, error: expect.stringContaining("--redeploy") });
  });

  it("allows the same commit with redeploy", () => {
    const plan = planDeploy(
      base({ vmEntrySha256: "f00d", vmRecord: record("abc123"), redeploy: true }),
    );
    expect(plan).toMatchObject({ ok: true, mode: "replace" });
  });

  it("allows a different commit", () => {
    expect(planDeploy(base({ vmEntrySha256: "f00d", vmRecord: record("old") })).ok).toBe(true);
  });

  it.each([
    ["listed", JSON.stringify({ plugins: ["data/plugins/notes/index.js"], other: 1 }), true],
    ["not listed", JSON.stringify({ plugins: ["data/plugins/other/index.js"] }), false],
    ["without a plugins key", JSON.stringify({ other: 1 }), false],
    ["missing", undefined, null],
    ["invalid JSON", "{nope", null],
    ["mis-shaped", JSON.stringify({ plugins: "data/plugins/notes/index.js" }), null],
  ] as const)("configured when the config is %s → %s", (_label, vmConfigText, expected) => {
    expect(okPlan(base({ vmConfigText })).configured).toBe(expected);
  });
});

describe("formatDeployPlan", () => {
  it("names the plugin, commit, target and mode", () => {
    const input = base({ vmEntrySha256: "beef" });
    const text = formatDeployPlan(okPlan(input), input);
    expect(text).toContain("notes");
    expect(text).toContain("abc123");
    expect(text).toContain("data/plugins/notes/index.js");
    expect(text).toContain("replace");
  });

  it("names create for a new plugin", () => {
    const input = base();
    expect(formatDeployPlan(okPlan(input), input)).toContain("create");
  });

  it("warns when the configuration does not list the plugin", () => {
    const input = base({ vmConfigText: JSON.stringify({ plugins: [] }) });
    expect(formatDeployPlan(okPlan(input), input)).toContain("Warning:");
  });

  it.each([
    ["listed", JSON.stringify({ plugins: ["data/plugins/notes/index.js"] })],
    ["unreadable", undefined],
  ])("does not warn when the configuration is %s", (_label, vmConfigText) => {
    const input = base({ vmConfigText });
    expect(formatDeployPlan(okPlan(input), input)).not.toContain("Warning:");
  });
});
