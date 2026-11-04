import { type Config, findRepoByName, getConfig, type RepositoryConfig } from "../../config.js";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import {
  getOwnerUserId,
  notifyOwnerBestEffort,
  type OwnerNotifierDeps,
  sendOwnerDm,
} from "../../slack/ownerDm.js";
import { getActiveTesterRuns } from "../concurrency.js";
import {
  loadResolvedTesterServices,
  type ResolvedTesterServices,
  type SharedTesterServiceSpec,
  type TesterBaseline,
} from "../servicesConfig.js";
import {
  type EnsuredSharedService,
  ensureSharedServices,
  sharedInstancesFor,
  uniqueSharedSpecs,
} from "../sharedServices.js";
import { typesenseApiKey } from "../slotIsolation.js";
import { buildBaseline, defaultBuildBaselineDeps } from "./build.js";
import { type BaselineRegistry, baselineRegistry } from "./state.js";
import type { BaselineTargets } from "./types.js";

type SharedEntries = ResolvedTesterServices["shared"];
type SlotIsolation = NonNullable<SharedTesterServiceSpec["slotIsolation"]>;

function specFor(shared: SharedEntries, isolation: SlotIsolation): SharedTesterServiceSpec | null {
  return shared.find((entry) => entry.spec.slotIsolation === isolation)?.spec ?? null;
}

/**
 * The shared services a repo's baseline builds against, or null when MySQL isn't usable.
 * Throws when a declared Typesense service is missing or has no known API key: the baseline
 * would otherwise build without resetting its collections.
 */
export function baselineTargetsFrom(
  shared: SharedEntries,
  ensured: EnsuredSharedService[],
  slot: number | undefined,
): BaselineTargets | null {
  const mysqlSpec = specFor(shared, "mysql");
  if (!mysqlSpec) return null;
  const mysql = ensured.find((service) => service.name === mysqlSpec.name);
  if (!mysql?.rootPassword) return null;

  const targets: BaselineTargets = {
    mysql: { host: mysql.host, port: mysql.port, rootPassword: mysql.rootPassword },
  };

  const typesenseSpec = specFor(shared, "typesense");
  if (typesenseSpec) {
    const typesense = ensured.find((service) => service.name === typesenseSpec.name);
    if (!typesense) throw new Error(`Shared service ${typesenseSpec.name} is not running`);
    const apiKey = typesenseApiKey(typesenseSpec);
    if (!apiKey) throw new Error(`No API key known for shared service ${typesenseSpec.name}`);
    targets.typesense = { host: typesense.host, port: typesense.port, apiKey };
  }

  if (typeof slot === "number") {
    const redisSpec = specFor(shared, "redis");
    if (redisSpec) {
      const redis = ensured.find(
        (service) => service.name === redisSpec.name && service.slot === slot,
      );
      if (redis) targets.redis = { host: redis.host, port: redis.port };
    }
  }

  return targets;
}

export interface BaselineRuntimeDeps extends OwnerNotifierDeps {
  registry: BaselineRegistry;
  getConfig: () => Config;
  findRepoByName: (name: string, config: Config) => RepositoryConfig | undefined;
  loadResolvedTesterServices: typeof loadResolvedTesterServices;
  ensureSharedServices: typeof ensureSharedServices;
  buildBaseline: typeof buildBaseline;
  activeRunsForRepo: (repo: string) => number;
}

export const defaultBaselineRuntimeDeps: BaselineRuntimeDeps = {
  registry: baselineRegistry,
  getConfig,
  findRepoByName,
  loadResolvedTesterServices,
  ensureSharedServices,
  buildBaseline,
  activeRunsForRepo: (repo) => getActiveTesterRuns().filter((run) => run.repo === repo).length,
  getOwnerUserId,
  sendOwnerDm,
};

/**
 * Builds (or rebuilds) a repo's tester data baseline against its shared services.
 * Never throws: a failure is logged and recorded as the repo's baseline state.
 */
export async function rebuildBaseline(
  repoName: string,
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): Promise<void> {
  try {
    const config = deps.getConfig();
    const tester = config.tester;
    if (!tester?.enabled || !tester.dockerProxyUrl) return;
    const repo = deps.findRepoByName(repoName, config);
    if (!repo) return;

    const loaded = deps.loadResolvedTesterServices(repoName);
    if (!loaded.ok) {
      logger.warn(
        `Tester baseline ${repoName}: not built, services config is invalid: ${loaded.error}`,
      );
      return;
    }
    const baseline = loaded.services.baseline;
    if (baseline === null) return;
    // Before the first await: a run starting meanwhile must not pick the about-to-reset baseline.
    deps.registry.set(repoName, { status: "building" });

    const ensured = await deps.ensureSharedServices({
      instances: sharedInstancesFor(uniqueSharedSpecs(loaded.services.shared), []),
      declared: loaded.services.sharedDeclared,
      tester,
      canRecreate: () => deps.activeRunsForRepo(repoName) === 0,
    });

    const targets = baselineTargetsFrom(loaded.services.shared, ensured, undefined);
    if (targets === null) {
      const error = "No MySQL root password known for the baseline's shared service";
      deps.registry.set(repoName, { status: "failed", error });
      logger.warn(`Tester baseline ${repoName}: ${error}`);
      return;
    }

    await deps.buildBaseline(
      { repo, baseline, targets },
      {
        ...defaultBuildBaselineDeps,
        registry: deps.registry,
        notifyOwner: (text) => notifyOwnerBestEffort(text, deps),
      },
    );
  } catch (err) {
    const error = errorMessage(err);
    deps.registry.set(repoName, { status: "failed", error });
    logger.warn(`Tester baseline ${repoName}: build failed: ${error}`);
  }
}

/** A tester run started on the repo: its baseline must not be reset while it runs. */
export function onTesterRunStart(
  repoName: string,
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): void {
  deps.registry.cancelIdleReset(repoName);
}

/** A tester run ended: once the repo is idle, rebuild a dirtied baseline after the idle delay. */
export function onTesterRunEnd(
  repoName: string,
  baseline: TesterBaseline,
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): void {
  if (deps.activeRunsForRepo(repoName) > 0) return;
  deps.registry.armIdleReset(repoName, baseline.resetAfterIdleMinutes, () => {
    if (!deps.registry.isDirty(repoName) || deps.activeRunsForRepo(repoName) > 0) return;
    rebuildBaseline(repoName, deps).catch((err) =>
      logger.warn(`Tester baseline ${repoName}: idle rebuild failed: ${errorMessage(err)}`),
    );
  });
}

/**
 * Soft restart: rebuild each repo's baseline from the reloaded config, one repo at a time.
 * A repo with a build in flight is left alone. A repo with active runs is marked dirty instead,
 * so the idle reset rebuilds it once its runs end. Never throws.
 */
export async function startSoftRestartBaselineBuilds(
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): Promise<void> {
  try {
    for (const repo of deps.getConfig().repositories) {
      if (deps.registry.get(repo.name)?.status === "building") continue;
      if (deps.activeRunsForRepo(repo.name) > 0) {
        deps.registry.markDirty(repo.name);
        continue;
      }
      await rebuildBaseline(repo.name, deps);
    }
  } catch (err) {
    logger.warn(`Tester baseline: soft-restart builds failed: ${errorMessage(err)}`);
  }
}

/** Boot: build every configured repo's baseline, one repo at a time. Never throws. */
export async function startBootBaselineBuilds(
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): Promise<void> {
  try {
    for (const repo of deps.getConfig().repositories) {
      await rebuildBaseline(repo.name, deps);
    }
  } catch (err) {
    logger.warn(`Tester baseline: boot builds failed: ${errorMessage(err)}`);
  }
}
