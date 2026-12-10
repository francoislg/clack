import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckRunResult, runShellCommand } from "../../changes/verification/runner.js";
import { summarizeFailure } from "./failureSummary.js";
import {
  runBaselineCommand,
  type RunBaselineCommandDeps,
  type RunBaselineCommandOptions,
} from "./runCommand.js";

vi.mock("./failureSummary.js", () => ({ summarizeFailure: vi.fn() }));

beforeEach(() => {
  vi.mocked(summarizeFailure).mockReset().mockReturnValue({ step: null, excerpt: null });
});

function makeDeps(result: CheckRunResult, resultsTsv: string | null = null) {
  const deps = {
    runShellCommand: vi.fn<typeof runShellCommand>(async () => result),
    shellDeps: { spawn: vi.fn(), killGroup: vi.fn(() => true), now: () => 0 },
    appendExecutionLog: vi.fn<RunBaselineCommandDeps["appendExecutionLog"]>(),
    readTextFile: vi.fn<RunBaselineCommandDeps["readTextFile"]>(() => resultsTsv),
    scrub: vi.fn<RunBaselineCommandDeps["scrub"]>((text) =>
      text.replaceAll("tok123", "[scrubbed]"),
    ),
  } satisfies RunBaselineCommandDeps;
  return deps;
}

function makeOpts(overrides: Partial<RunBaselineCommandOptions> = {}): RunBaselineCommandOptions {
  return {
    label: "seed",
    command: "npm run seed",
    cwd: "/wt",
    env: { DB: "x" },
    timeoutSeconds: 60,
    logBranch: "branch-a",
    secrets: [],
    ...overrides,
  };
}

function fail(exitCode: number, timedOut = false, output = ""): CheckRunResult {
  return { result: "fail", checkName: "seed", exitCode, output, durationMs: 1234, timedOut };
}

function logged(deps: ReturnType<typeof makeDeps>): string[] {
  return deps.appendExecutionLog.mock.calls.map(([, line]) => line);
}

describe("runBaselineCommand", () => {
  it("maps exit 0 to ok", async () => {
    const deps = makeDeps({ result: "pass", checkName: "seed", durationMs: 1234 });
    const result = await runBaselineCommand(makeOpts(), deps);
    expect(result).toEqual({ outcome: "ok", exitCode: 0, timedOut: false, durationMs: 1234 });
    expect(logged(deps)).toEqual(["Data step seed: ok (exit 0, 1.2s)"]);
  });

  it("maps exit 1 to failed", async () => {
    const result = await runBaselineCommand(makeOpts(), makeDeps(fail(1)));
    expect(result.outcome).toBe("failed");
    expect(result.exitCode).toBe(1);
  });

  it("maps exit 2 to invalid", async () => {
    const result = await runBaselineCommand(makeOpts(), makeDeps(fail(2)));
    expect(result.outcome).toBe("invalid");
  });

  it("maps exit 2 with a timeout to failed", async () => {
    const deps = makeDeps(fail(2, true));
    const result = await runBaselineCommand(makeOpts(), deps);
    expect(result).toEqual({
      outcome: "failed",
      exitCode: 2,
      timedOut: true,
      durationMs: 1234,
      failure: { step: null, excerpt: null },
    });
    expect(logged(deps)[0]).toBe("Data step seed: failed (exit 2, timed out, 1.2s)");
  });

  it("summarizes a failure from results.tsv and the output, redacted", async () => {
    vi.mocked(summarizeFailure).mockReturnValue({
      step: "seed-hunter2",
      excerpt: "Error: token tok123 rejected",
    });
    const deps = makeDeps(fail(1, false, "boom"), "seed\tFAIL\tsee log");
    const result = await runBaselineCommand(makeOpts({ secrets: ["hunter2"] }), deps);
    expect(summarizeFailure).toHaveBeenCalledWith({
      resultsTsv: "seed\tFAIL\tsee log",
      output: "boom",
      cwd: "/wt",
      readTextFile: deps.readTextFile,
    });
    expect(result.failure).toEqual({
      step: "seed-[redacted]",
      excerpt: "Error: token [scrubbed] rejected",
    });
  });

  it("does not summarize on ok", async () => {
    const deps = makeDeps({ result: "pass", checkName: "seed", durationMs: 0 });
    const result = await runBaselineCommand(makeOpts(), deps);
    expect(summarizeFailure).not.toHaveBeenCalled();
    expect(result.failure).toBeUndefined();
  });

  it("maps exit -1 to failed", async () => {
    const result = await runBaselineCommand(makeOpts(), makeDeps(fail(-1)));
    expect(result.outcome).toBe("failed");
  });

  it("passes the label, command, cwd, timeout and env through", async () => {
    const deps = makeDeps({ result: "pass", checkName: "seed", durationMs: 0 });
    await runBaselineCommand(makeOpts(), deps);
    expect(deps.runShellCommand).toHaveBeenCalledWith(
      { name: "seed", command: "npm run seed", cwd: "/wt", timeoutSeconds: 60, env: { DB: "x" } },
      deps.shellDeps,
    );
    expect(deps.readTextFile).toHaveBeenCalledWith(resolve("/wt/.worktree/results.tsv"));
  });

  it("logs each non-empty results.tsv line", async () => {
    const deps = makeDeps(
      { result: "pass", checkName: "seed", durationMs: 0 },
      "users\t10\n\norders\t5\n",
    );
    await runBaselineCommand(makeOpts(), deps);
    expect(logged(deps).slice(1)).toEqual([
      "Data step seed result: users | 10",
      "Data step seed result: orders | 5",
    ]);
  });

  it("redacts secrets and scrubs logged output", async () => {
    const deps = makeDeps(fail(1, false, "pw=hunter2 token=tok123"), "row\thunter2");
    await runBaselineCommand(makeOpts({ secrets: ["", "hunter2"] }), deps);
    expect(logged(deps)).toEqual([
      "Data step seed: failed (exit 1, 1.2s)",
      "Data step seed result: row | [redacted]",
      "Data step seed output:\npw=[redacted] token=[scrubbed]",
    ]);
    expect(deps.scrub).toHaveBeenCalledWith("Data step seed output:\npw=hunter2 token=tok123");
  });

  it("does not log output on ok", async () => {
    const deps = makeDeps({ result: "pass", checkName: "seed", durationMs: 0 });
    await runBaselineCommand(makeOpts(), deps);
    expect(logged(deps).some((line) => line.includes("output:"))).toBe(false);
  });
});
