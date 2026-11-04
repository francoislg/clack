import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { appendExecutionLog } from "../../changes/persistence.js";
import {
  defaultRunVerificationChecksDeps,
  runShellCommand,
} from "../../changes/verification/runner.js";
import { scrub } from "../../secretRedaction.js";

export type CommandOutcome = "ok" | "failed" | "invalid";

export interface BaselineCommandResult {
  outcome: CommandOutcome;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
}

export interface RunBaselineCommandOptions {
  label: string;
  command: string;
  cwd: string;
  env: Record<string, string>;
  timeoutSeconds: number;
  logBranch: string;
  secrets: string[];
}

export interface RunBaselineCommandDeps {
  runShellCommand: typeof runShellCommand;
  shellDeps: Parameters<typeof runShellCommand>[1];
  appendExecutionLog: (branch: string, line: string) => void;
  readTextFile: (path: string) => string | null;
  scrub: (text: string) => string;
}

function readTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

export const defaultRunBaselineCommandDeps: RunBaselineCommandDeps = {
  runShellCommand,
  shellDeps: defaultRunVerificationChecksDeps,
  appendExecutionLog,
  readTextFile,
  scrub,
};

export async function runBaselineCommand(
  opts: RunBaselineCommandOptions,
  deps: RunBaselineCommandDeps = defaultRunBaselineCommandDeps,
): Promise<BaselineCommandResult> {
  const result = await deps.runShellCommand(
    {
      name: opts.label,
      command: opts.command,
      cwd: opts.cwd,
      timeoutSeconds: opts.timeoutSeconds,
      env: opts.env,
    },
    deps.shellDeps,
  );
  const exitCode = result.result === "pass" ? 0 : result.exitCode;
  const timedOut = result.result === "pass" ? false : result.timedOut;
  const output = result.result === "pass" ? "" : result.output;
  const outcome: CommandOutcome =
    !timedOut && exitCode === 0 ? "ok" : !timedOut && exitCode === 2 ? "invalid" : "failed";

  const redact = (text: string): string => {
    let out = deps.scrub(text);
    for (const secret of opts.secrets) {
      if (secret) out = out.replaceAll(secret, "[redacted]");
    }
    return out;
  };
  const log = (line: string): void => deps.appendExecutionLog(opts.logBranch, redact(line));

  const seconds = (result.durationMs / 1000).toFixed(1);
  log(
    `Data step ${opts.label}: ${outcome} (exit ${exitCode}${timedOut ? ", timed out" : ""}, ${seconds}s)`,
  );

  const results = deps.readTextFile(resolve(opts.cwd, ".worktree", "results.tsv"));
  if (results !== null) {
    for (const line of results.split("\n")) {
      if (line.trim() === "") continue;
      log(`Data step ${opts.label} result: ${line.replaceAll("\t", " | ")}`);
    }
  }

  if (outcome !== "ok" && output) {
    log(`Data step ${opts.label} output:\n${output}`);
  }

  return { outcome, exitCode, timedOut, durationMs: result.durationMs };
}
