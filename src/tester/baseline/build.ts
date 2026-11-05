import { buildCommandEnv } from "../../changes/verification/commandEnv.js";
import type { RepositoryConfig } from "../../config.js";
import { errorMessage } from "../../errors.js";
import { t } from "../../i18n/t.js";
import { logger } from "../../logger.js";
import type { TesterBaseline } from "../servicesConfig.js";
import {
  deleteTypesenseCollections,
  type MysqlSlotCredentials,
  resetBaselineDatabase,
} from "../slotIsolation.js";
import { BASELINE_PREFIX, buildAppEnv } from "./commandEnv.js";
import { BUILD_TIMEOUT_SECONDS, PREPARE_TIMEOUT_SECONDS } from "./dataStep.js";
import {
  type BaselineCommandResult,
  defaultRunBaselineCommandDeps,
  runBaselineCommand,
  type RunBaselineCommandOptions,
} from "./runCommand.js";
import { type BaselineRegistry, baselineRegistry } from "./state.js";
import type { BaselineState, BaselineTargets } from "./types.js";
import { type BaselineWorkspace, prepareBaselineWorkspace } from "./workspace.js";

export interface BuildBaselineInput {
  repo: RepositoryConfig;
  baseline: TesterBaseline;
  targets: BaselineTargets;
  /** Recorded on the `ready` state; see `baselineConfigFingerprint`. */
  configFingerprint: string;
}

export interface BuildBaselineDeps {
  registry: BaselineRegistry;
  prepareBaselineWorkspace: (repo: RepositoryConfig) => Promise<BaselineWorkspace>;
  resetBaselineDatabase: (
    opts: Parameters<typeof resetBaselineDatabase>[0],
  ) => Promise<MysqlSlotCredentials>;
  deleteTypesenseCollections: (
    opts: Parameters<typeof deleteTypesenseCollections>[0],
  ) => Promise<string[]>;
  runCommand: (opts: RunBaselineCommandOptions) => Promise<BaselineCommandResult>;
  notifyOwner: (text: string) => Promise<void>;
  processEnv: Record<string, string | undefined>;
  now: () => Date;
}

export const defaultBuildBaselineDeps: BuildBaselineDeps = {
  registry: baselineRegistry,
  prepareBaselineWorkspace: (repo) => prepareBaselineWorkspace(repo),
  resetBaselineDatabase: (opts) => resetBaselineDatabase(opts),
  deleteTypesenseCollections: (opts) => deleteTypesenseCollections(opts),
  runCommand: (opts) =>
    runBaselineCommand(opts, {
      ...defaultRunBaselineCommandDeps,
      appendExecutionLog: (_branch, line) => logger.info(line),
    }),
  notifyOwner: async (text) => {
    logger.warn(`Tester baseline: no owner notifier configured, dropping: ${text}`);
  },
  processEnv: process.env,
  now: () => new Date(),
};

class BaselineCommandError extends Error {
  constructor(
    readonly step: string,
    exit: string,
    readonly excerpt: string | null,
  ) {
    super(`${step} ${exit}${excerpt ? `: ${excerpt}` : ""}`);
  }
}

export async function buildBaseline(
  input: BuildBaselineInput,
  deps: BuildBaselineDeps = defaultBuildBaselineDeps,
): Promise<BaselineState | null> {
  const { repo, baseline, targets, configFingerprint } = input;
  const { registry } = deps;
  if (!registry.tryLock(repo.name)) return null;
  registry.set(repo.name, { status: "building" });

  try {
    const workspace = await deps.prepareBaselineWorkspace(repo);
    const creds = await deps.resetBaselineDatabase({ ...targets.mysql, repo: repo.name });
    if (targets.typesense) {
      await deps.deleteTypesenseCollections({
        ...targets.typesense,
        prefix: `${BASELINE_PREFIX}_`,
      });
    }

    const appEnv = buildAppEnv({
      baseline,
      mode: "isolated",
      slot: 1,
      mysql: {
        host: targets.mysql.host,
        port: targets.mysql.port,
        database: creds.database,
        user: creds.user,
        password: creds.password,
      },
      baselineDatabase: creds.database,
      prefix: BASELINE_PREFIX,
      typesense: targets.typesense,
      redis: targets.redis,
    });
    const env = buildCommandEnv(appEnv, deps.processEnv);
    const secrets = [creds.password, targets.mysql.rootPassword, targets.typesense?.apiKey].filter(
      (secret): secret is string => secret !== undefined,
    );

    const run = async (label: string, command: string, timeoutSeconds: number): Promise<void> => {
      const result = await deps.runCommand({
        label,
        command,
        cwd: workspace.path,
        env,
        timeoutSeconds,
        logBranch: `tester-baseline-${repo.name}`,
        secrets,
      });
      if (result.outcome === "invalid") {
        try {
          await deps.notifyOwner(
            t("tester.baseline_command_invalid", { repo: repo.name, command: label }),
          );
        } catch (err) {
          logger.warn(`Tester baseline: owner notification failed: ${errorMessage(err)}`);
        }
      }
      if (result.outcome !== "ok") {
        const step = result.failure?.step ? `${label} → ${result.failure.step}` : label;
        const exit = `exited ${result.exitCode}${result.timedOut ? " (timed out)" : ""}`;
        throw new BaselineCommandError(step, exit, result.failure?.excerpt ?? null);
      }
    };

    for (const command of baseline.prepare) {
      await run("prepare", command, PREPARE_TIMEOUT_SECONDS);
    }
    await run("build", baseline.build, BUILD_TIMEOUT_SECONDS);

    const state: BaselineState = {
      status: "ready",
      sha: workspace.sha,
      builtAt: deps.now(),
      configFingerprint,
    };
    registry.set(repo.name, state);
    registry.clearDirty(repo.name);
    logger.info(`Tester baseline for ${repo.name} built at ${workspace.sha}`);
    return state;
  } catch (err) {
    const message = errorMessage(err);
    const state: BaselineState = { status: "failed", error: message };
    registry.set(repo.name, state);
    logger.warn(`Tester baseline for ${repo.name} failed: ${message}`);
    // Isolated runs execute the same declared commands, so only a failure outside them
    // leaves isolated runs as a working fallback.
    const text =
      err instanceof BaselineCommandError
        ? t("tester.baseline_build_failed", {
            repo: repo.name,
            step: err.step,
            detail: err.excerpt ? `\`\`\`${err.excerpt}\`\`\`` : message,
          })
        : t("tester.baseline_setup_failed", { repo: repo.name, detail: message });
    try {
      await deps.notifyOwner(text);
    } catch (notifyErr) {
      logger.warn(`Tester baseline: owner notification failed: ${errorMessage(notifyErr)}`);
    }
    return state;
  } finally {
    registry.unlock(repo.name);
  }
}
