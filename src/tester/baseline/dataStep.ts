import { appendExecutionLog } from "../../changes/persistence.js";
import { buildCommandEnv } from "../../changes/verification/commandEnv.js";
import type { RepositoryConfig } from "../../config.js";
import { errorMessage } from "../../errors.js";
import { t } from "../../i18n/t.js";
import { logger } from "../../logger.js";
import type { TesterBaseline } from "../servicesConfig.js";
import {
  baselineDatabaseName,
  cloneBaselineInto,
  type MysqlSlotCredentials,
  recreateSlotDatabase,
  resetTypesenseSlot,
} from "../slotIsolation.js";
import type { BuildBaselineDeps } from "./build.js";
import { BASELINE_PREFIX, buildAppEnv, slotPrefix } from "./commandEnv.js";
import { listChangedFiles } from "./changedFiles.js";
import { effectiveMode, maxMode, modeAfterCheck, resolveDataMode } from "./resolveMode.js";
import { defaultRunBaselineCommandDeps, runBaselineCommand } from "./runCommand.js";
import type { BaselineState, BaselineTargets, DataMode, TesterDataSetup } from "./types.js";

export const PREPARE_TIMEOUT_SECONDS = 300;
export const CHECK_TIMEOUT_SECONDS = 120;
export const CLONE_TIMEOUT_SECONDS = 300;
export const BUILD_TIMEOUT_SECONDS = 900;

export interface DataStepInput {
  repo: RepositoryConfig;
  baseline: TesterBaseline;
  state: BaselineState | undefined;
  isolatedOverride: boolean;
  worktreePath: string;
  logBranch: string;
  slot: number;
  slotCredentials: MysqlSlotCredentials;
  targets: BaselineTargets;
}

export type DataStepResult =
  | { ok: true; setup: TesterDataSetup; reasons: string[] }
  | { ok: false; error: string };

export interface DataStepDeps {
  listChangedFiles: (worktreePath: string, defaultBranch: string) => Promise<string[] | null>;
  cloneBaselineInto: (opts: Parameters<typeof cloneBaselineInto>[0]) => Promise<{ tables: number }>;
  recreateSlotDatabase: (opts: Parameters<typeof recreateSlotDatabase>[0]) => Promise<void>;
  resetTypesenseSlot: (opts: Parameters<typeof resetTypesenseSlot>[0]) => Promise<string[]>;
  runCommand: BuildBaselineDeps["runCommand"];
  appendExecutionLog: (branch: string, line: string) => void;
  notifyOwner: (text: string) => Promise<void>;
  processEnv: Record<string, string | undefined>;
}

export const defaultDataStepDeps: DataStepDeps = {
  listChangedFiles: (worktreePath, defaultBranch) => listChangedFiles(worktreePath, defaultBranch),
  cloneBaselineInto: (opts) => cloneBaselineInto(opts),
  recreateSlotDatabase: (opts) => recreateSlotDatabase(opts),
  resetTypesenseSlot: (opts) => resetTypesenseSlot(opts),
  runCommand: (opts) => runBaselineCommand(opts, defaultRunBaselineCommandDeps),
  appendExecutionLog,
  notifyOwner: async (text) => {
    logger.warn(`Tester data step: no owner notifier configured, dropping: ${text}`);
  },
  processEnv: process.env,
};

export async function runDataStep(
  input: DataStepInput,
  deps: DataStepDeps = defaultDataStepDeps,
): Promise<DataStepResult> {
  const { repo, baseline, state, worktreePath, logBranch, slot, slotCredentials, targets } = input;
  const hasClone = baseline.clone !== undefined;
  const baselineDatabase = baselineDatabaseName(repo.name);
  const secrets = [
    slotCredentials.password,
    targets.mysql.rootPassword,
    targets.typesense?.apiKey,
  ].filter((secret): secret is string => secret !== undefined);
  const log = (line: string): void => deps.appendExecutionLog(logBranch, line);

  const envFor = (mode: DataMode): Record<string, string> =>
    buildAppEnv({
      baseline,
      mode,
      slot,
      mysql: {
        host: targets.mysql.host,
        port: targets.mysql.port,
        user: slotCredentials.user,
        password: slotCredentials.password,
        database: mode === "shared" ? baselineDatabase : slotCredentials.database,
      },
      baselineDatabase,
      prefix: mode === "isolated" ? slotPrefix(slot) : BASELINE_PREFIX,
      typesense: targets.typesense,
      redis: targets.redis,
    });

  const run = async (label: string, command: string, mode: DataMode, timeoutSeconds: number) => {
    const result = await deps.runCommand({
      label,
      command,
      cwd: worktreePath,
      env: buildCommandEnv(envFor(mode), deps.processEnv),
      timeoutSeconds,
      logBranch,
      secrets,
    });
    if (result.outcome === "invalid") {
      try {
        await deps.notifyOwner(
          t("tester.baseline_command_invalid", { repo: repo.name, command: label }),
        );
      } catch (err) {
        logger.warn(`Tester data step: owner notification failed: ${errorMessage(err)}`);
      }
    }
    return result;
  };

  try {
    const changed = await deps.listChangedFiles(worktreePath, repo.branch || "main");
    const resolution = resolveDataMode({
      isolatedOverride: input.isolatedOverride,
      state,
      changedFiles: changed,
      isolatedPaths: baseline.isolatedPaths,
      clonePaths: baseline.clonePaths,
    });
    const reasons = [...resolution.reasons];
    let mode = effectiveMode(resolution.mode, hasClone);
    log(`Data step: mode ${mode} (${reasons.join("; ") || "no rule matched"})`);

    for (const command of baseline.prepare) {
      const result = await run("prepare", command, mode, PREPARE_TIMEOUT_SECONDS);
      if (result.outcome !== "ok") {
        return { ok: false, error: `Data step prepare failed (exit ${result.exitCode})` };
      }
    }

    if (mode === "shared") {
      const result = await run("check", baseline.check, mode, CHECK_TIMEOUT_SECONDS);
      const next = effectiveMode(maxMode(mode, modeAfterCheck(result.outcome)), hasClone);
      if (next !== mode) {
        reasons.push(`check ${result.outcome}`);
        mode = next;
      }
    }

    if (mode === "clone" && baseline.clone !== undefined) {
      let copied = true;
      try {
        await deps.cloneBaselineInto({ ...targets.mysql, repo: repo.name, slot });
      } catch (err) {
        copied = false;
        mode = "isolated";
        reasons.push(`clone copy failed: ${errorMessage(err)}`);
      }
      if (copied) {
        const result = await run("clone", baseline.clone, "clone", CLONE_TIMEOUT_SECONDS);
        if (result.outcome !== "ok") {
          mode = "isolated";
          reasons.push(`clone ${result.outcome}`);
        }
      }
    }

    if (mode === "isolated") {
      await deps.recreateSlotDatabase({ ...targets.mysql, slot });
      if (targets.typesense) {
        await deps.resetTypesenseSlot({ ...targets.typesense, slot });
      }
      const result = await run("build", baseline.build, "isolated", BUILD_TIMEOUT_SECONDS);
      if (result.outcome !== "ok") {
        return {
          ok: false,
          error: `Data step build failed (exit ${result.exitCode}${result.timedOut ? ", timed out" : ""})`,
        };
      }
    }

    const escalations = reasons.slice(resolution.reasons.length);
    log(
      `Data step: final mode ${mode}${escalations.length > 0 ? ` (${escalations.join("; ")})` : ""}`,
    );
    return { ok: true, setup: { mode, env: envFor(mode) }, reasons };
  } catch (err) {
    return { ok: false, error: `Data step failed: ${errorMessage(err)}` };
  }
}
