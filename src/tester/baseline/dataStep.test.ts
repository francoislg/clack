import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { z } from "zod";
import type { RepositoryConfig } from "../../config.js";
import { t } from "../../i18n/t.js";
import { type TesterBaseline, testerBaselineSchema } from "../servicesConfig.js";
import type { BaselineCommandResult, CommandOutcome } from "./runCommand.js";
import { type DataStepDeps, type DataStepInput, runDataStep } from "./dataStep.js";

const repo: RepositoryConfig = {
  name: "app",
  url: "https://example.test/app.git",
  description: "",
  branch: "develop",
};
const slotCredentials = { database: "tester_s3", user: "tester_s3", password: "slotpw" };
const mysql = { host: "mysql", port: 3306, rootPassword: "rootpw" };
const typesense = { host: "ts", port: 8108, apiKey: "tskey" };

let deps: {
  listChangedFiles: Mock<DataStepDeps["listChangedFiles"]>;
  cloneBaselineInto: Mock<DataStepDeps["cloneBaselineInto"]>;
  recreateSlotDatabase: Mock<DataStepDeps["recreateSlotDatabase"]>;
  resetTypesenseSlot: Mock<DataStepDeps["resetTypesenseSlot"]>;
  runCommand: Mock<DataStepDeps["runCommand"]>;
  appendExecutionLog: Mock<DataStepDeps["appendExecutionLog"]>;
  notifyOwner: Mock<DataStepDeps["notifyOwner"]>;
  processEnv: { [key: string]: string | undefined };
};
let outcomes: Map<string, CommandOutcome>;

function makeBaseline(
  overrides: Partial<z.input<typeof testerBaselineSchema>> = {},
): TesterBaseline {
  return testerBaselineSchema.parse({
    prepare: ["pnpm install"],
    build: "pnpm seed",
    check: "pnpm check",
    clone: "pnpm migrate",
    clonePaths: ["migrations/**"],
    isolatedPaths: ["seeds/**"],
    prefixEnv: "APP_PREFIX",
    ...overrides,
  });
}

function makeInput(overrides: Partial<DataStepInput> = {}): DataStepInput {
  return {
    repo,
    baseline: makeBaseline(),
    state: {
      status: "ready",
      sha: "abc",
      builtAt: new Date("2026-11-04T12:00:00Z"),
      configFingerprint: "fp",
    },
    isolatedOverride: false,
    worktreePath: "/wt/app",
    logBranch: "feature-x",
    slot: 3,
    slotCredentials,
    targets: { mysql, typesense },
    ...overrides,
  };
}

function result(outcome: CommandOutcome): BaselineCommandResult {
  const exitCode = outcome === "ok" ? 0 : outcome === "invalid" ? 2 : 1;
  return { outcome, exitCode, timedOut: false, durationMs: 1 };
}

function labels(): string[] {
  return deps.runCommand.mock.calls.map(([opts]) => opts.label);
}

function envOf(label: string): { [key: string]: string } {
  const call = deps.runCommand.mock.calls.find(([opts]) => opts.label === label);
  if (!call) throw new Error(`no ${label} command ran`);
  return call[0].env;
}

beforeEach(() => {
  outcomes = new Map();
  deps = {
    listChangedFiles: vi.fn<DataStepDeps["listChangedFiles"]>(),
    cloneBaselineInto: vi.fn<DataStepDeps["cloneBaselineInto"]>(),
    recreateSlotDatabase: vi.fn<DataStepDeps["recreateSlotDatabase"]>(),
    resetTypesenseSlot: vi.fn<DataStepDeps["resetTypesenseSlot"]>(),
    runCommand: vi.fn<DataStepDeps["runCommand"]>(),
    appendExecutionLog: vi.fn<DataStepDeps["appendExecutionLog"]>(),
    notifyOwner: vi.fn<DataStepDeps["notifyOwner"]>(),
    processEnv: { PATH: "/bin" },
  };
  deps.listChangedFiles.mockResolvedValue(["src/index.ts"]);
  deps.cloneBaselineInto.mockResolvedValue({ tables: 4 });
  deps.recreateSlotDatabase.mockResolvedValue();
  deps.resetTypesenseSlot.mockResolvedValue([]);
  deps.runCommand.mockImplementation(async (opts) => result(outcomes.get(opts.label) ?? "ok"));
  deps.notifyOwner.mockResolvedValue();
});

describe("runDataStep", () => {
  it("stays shared when the check passes", async () => {
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({ ok: true, setup: { mode: "shared" } });
    expect(deps.listChangedFiles).toHaveBeenCalledWith("/wt/app", "develop");
    expect(labels()).toEqual(["prepare", "check"]);
    expect(deps.runCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "check",
        command: "pnpm check",
        cwd: "/wt/app",
        logBranch: "feature-x",
        timeoutSeconds: 120,
        secrets: ["slotpw", "rootpw", "tskey"],
      }),
    );
    expect(deps.runCommand).toHaveBeenCalledWith(
      expect.objectContaining({ label: "prepare", timeoutSeconds: 300 }),
    );
    expect(envOf("check").MYSQL_DATABASE).toBe("tester_base_app");
    expect(envOf("check").PATH).toBe("/bin");
    expect(res).toMatchObject({
      setup: { env: { MYSQL_DATABASE: "tester_base_app", APP_PREFIX: "base" } },
    });
    expect(deps.cloneBaselineInto).not.toHaveBeenCalled();
    expect(deps.recreateSlotDatabase).not.toHaveBeenCalled();
    expect(deps.appendExecutionLog).toHaveBeenCalledWith(
      "feature-x",
      "Data step: mode shared (no rule matched)",
    );
  });

  it("moves to clone when the check fails", async () => {
    outcomes.set("check", "failed");
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({ ok: true, setup: { mode: "clone" }, reasons: ["check failed"] });
    expect(deps.cloneBaselineInto).toHaveBeenCalledWith({ ...mysql, repo: "app", slot: 3 });
    expect(deps.runCommand).toHaveBeenCalledWith(
      expect.objectContaining({ label: "clone", command: "pnpm migrate", timeoutSeconds: 300 }),
    );
    expect(envOf("clone").MYSQL_DATABASE).toBe("tester_s3");
    expect(envOf("clone").APP_PREFIX).toBe("base");
    expect(deps.recreateSlotDatabase).not.toHaveBeenCalled();
  });

  it("moves to isolated when the check fails and there is no clone command", async () => {
    outcomes.set("check", "failed");
    const res = await runDataStep(
      makeInput({ baseline: makeBaseline({ clone: undefined }) }),
      deps,
    );

    expect(res).toMatchObject({ ok: true, setup: { mode: "isolated" } });
    expect(deps.cloneBaselineInto).not.toHaveBeenCalled();
    expect(deps.recreateSlotDatabase).toHaveBeenCalledWith({ ...mysql, slot: 3 });
    expect(labels()).toEqual(["prepare", "check", "build"]);
  });

  it("moves to isolated and DMs the owner when the check is invalid", async () => {
    outcomes.set("check", "invalid");
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({
      ok: true,
      setup: { mode: "isolated" },
      reasons: ["check invalid"],
    });
    expect(deps.notifyOwner).toHaveBeenCalledWith(
      t("tester.baseline_command_invalid", { repo: "app", command: "check" }),
    );
    expect(deps.cloneBaselineInto).not.toHaveBeenCalled();
    expect(labels()).toEqual(["prepare", "check", "build"]);
  });

  it("clones without running the check when a changed file matches clonePaths", async () => {
    deps.listChangedFiles.mockResolvedValue(["migrations/001.sql"]);
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({ ok: true, setup: { mode: "clone" } });
    expect(labels()).toEqual(["prepare", "clone"]);
    expect(deps.cloneBaselineInto).toHaveBeenCalledWith({ ...mysql, repo: "app", slot: 3 });
  });

  it("falls back to an isolated build when the clone command fails", async () => {
    deps.listChangedFiles.mockResolvedValue(["migrations/001.sql"]);
    outcomes.set("clone", "failed");
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({ ok: true, setup: { mode: "isolated" } });
    expect(res).toMatchObject({ reasons: expect.arrayContaining(["clone failed"]) });
    expect(labels()).toEqual(["prepare", "clone", "build"]);
    expect(deps.runCommand).toHaveBeenCalledWith(
      expect.objectContaining({ label: "build", command: "pnpm seed", timeoutSeconds: 900 }),
    );
    expect(envOf("build").APP_PREFIX).toBe("s3");
    expect(envOf("build").MYSQL_DATABASE).toBe("tester_s3");
    expect(deps.recreateSlotDatabase).toHaveBeenCalledWith({ ...mysql, slot: 3 });
    expect(deps.resetTypesenseSlot).toHaveBeenCalledWith({ ...typesense, slot: 3 });
  });

  it("falls back to isolated when copying the baseline throws", async () => {
    deps.listChangedFiles.mockResolvedValue(["migrations/001.sql"]);
    deps.cloneBaselineInto.mockRejectedValue(new Error("no baseline db"));
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({ ok: true, setup: { mode: "isolated" } });
    expect(res).toMatchObject({
      reasons: expect.arrayContaining(["clone copy failed: no baseline db"]),
    });
    expect(labels()).toEqual(["prepare", "build"]);
    expect(deps.appendExecutionLog).toHaveBeenCalledWith(
      expect.any(String),
      "Data step: final mode isolated (clone copy failed: no baseline db)",
    );
  });

  it("fails when the isolated build fails", async () => {
    outcomes.set("build", "failed");
    const res = await runDataStep(makeInput({ isolatedOverride: true }), deps);

    expect(res).toEqual({ ok: false, error: "Data step build failed (exit 1)" });
  });

  it("fails when a prepare command fails", async () => {
    outcomes.set("prepare", "failed");
    const res = await runDataStep(makeInput(), deps);

    expect(res).toEqual({ ok: false, error: "Data step prepare failed (exit 1)" });
    expect(labels()).toEqual(["prepare"]);
  });

  it("goes isolated when the changed files cannot be listed", async () => {
    deps.listChangedFiles.mockResolvedValue(null);
    const res = await runDataStep(makeInput(), deps);

    expect(res).toMatchObject({ ok: true, setup: { mode: "isolated" } });
    expect(res).toMatchObject({
      reasons: expect.arrayContaining(["changed files could not be listed"]),
    });
    expect(labels()).toEqual(["prepare", "build"]);
  });

  it("goes isolated when the requester asks for it", async () => {
    const res = await runDataStep(makeInput({ isolatedOverride: true }), deps);

    expect(res).toMatchObject({
      ok: true,
      setup: { mode: "isolated" },
      reasons: ["requester asked for an isolated run"],
    });
    expect(labels()).toEqual(["prepare", "build"]);
    expect(envOf("prepare").APP_PREFIX).toBe("s3");
  });
});
