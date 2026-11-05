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
  type SharedServiceRecreated,
  sharedInstancesFor,
  uniqueSharedSpecs,
} from "../sharedServices.js";
import { typesenseApiKey } from "../slotIsolation.js";
import { buildBaseline, defaultBuildBaselineDeps } from "./build.js";
import { baselineConfigFingerprint } from "./inputs.js";
import { type BaselineQueue, baselineQueue } from "./queue.js";
import { type BaselineRegistry, baselineRegistry } from "./state.js";
import type { BaselineTargets } from "./types.js";
import { fetchedDefaultBranchCommit } from "./workspace.js";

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
  queue: BaselineQueue;
  activeRunsForRepo: (repo: string) => number;
  /** Active tester runs across every repo. */
  activeRunCount: () => number;
  fetchedDefaultBranchCommit: (repo: RepositoryConfig) => Promise<string>;
}

export const defaultBaselineRuntimeDeps: BaselineRuntimeDeps = {
  registry: baselineRegistry,
  getConfig,
  findRepoByName,
  loadResolvedTesterServices,
  ensureSharedServices,
  buildBaseline,
  queue: baselineQueue,
  activeRunsForRepo: (repo) => getActiveTesterRuns().filter((run) => run.repo === repo).length,
  activeRunCount: () => getActiveTesterRuns().length,
  fetchedDefaultBranchCommit: (repo) => fetchedDefaultBranchCommit(repo),
  getOwnerUserId,
  sendOwnerDm,
};

/** True while any repo's baseline build is running; a run must not recreate shared services then. */
export function isBaselineBuildInFlight(
  deps: Pick<BaselineRuntimeDeps, "queue"> = defaultBaselineRuntimeDeps,
): boolean {
  return deps.queue.isBusy();
}

interface BaselineInputs {
  services: ResolvedTesterServices;
  baseline: TesterBaseline;
  sharedSpecs: SharedTesterServiceSpec[];
  fingerprint: string;
}

/** A repo's current baseline inputs; `inputs` is null when it declares no baseline. */
function loadBaselineInputs(
  repoName: string,
  deps: BaselineRuntimeDeps,
): { ok: true; inputs: BaselineInputs | null } | { ok: false; error: string } {
  const loaded = deps.loadResolvedTesterServices(repoName);
  if (!loaded.ok) return loaded;
  const { baseline } = loaded.services;
  if (baseline === null) return { ok: true, inputs: null };
  const sharedSpecs = uniqueSharedSpecs(loaded.services.shared);
  return {
    ok: true,
    inputs: {
      services: loaded.services,
      baseline,
      sharedSpecs,
      fingerprint: baselineConfigFingerprint(baseline, sharedSpecs),
    },
  };
}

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

    const loaded = loadBaselineInputs(repoName, deps);
    if (!loaded.ok) {
      logger.warn(
        `Tester baseline ${repoName}: not built, services config is invalid: ${loaded.error}`,
      );
      return;
    }
    if (loaded.inputs === null) return;
    const { services, baseline, sharedSpecs, fingerprint } = loaded.inputs;
    // Before the first await: a run starting meanwhile must not pick the about-to-reset baseline.
    deps.registry.set(repoName, { status: "building" });

    const ensured = await deps.ensureSharedServices({
      instances: sharedInstancesFor(sharedSpecs, []),
      declared: services.sharedDeclared,
      tester,
      // Shared containers serve every repo's runs.
      canRecreate: () => deps.activeRunCount() === 0,
    });

    const targets = baselineTargetsFrom(services.shared, ensured, undefined);
    if (targets === null) {
      const error = "No MySQL root password known for the baseline's shared service";
      deps.registry.set(repoName, { status: "failed", error });
      logger.warn(`Tester baseline ${repoName}: ${error}`);
      return;
    }

    await deps.buildBaseline(
      {
        repo,
        baseline,
        targets,
        configFingerprint: fingerprint,
      },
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
    deps.queue
      .enqueue(repoName, async () => {
        if (!deps.registry.isDirty(repoName) || deps.activeRunsForRepo(repoName) > 0) return;
        await rebuildBaseline(repoName, deps);
      })
      .catch((err) =>
        logger.warn(`Tester baseline ${repoName}: idle rebuild failed: ${errorMessage(err)}`),
      );
  });
}

/**
 * True when the repo's ready, clean baseline was built from its current config and from the
 * commit its main clone last fetched. Any error reading those counts as out of date.
 */
async function baselineIsCurrent(
  repo: RepositoryConfig,
  deps: BaselineRuntimeDeps,
): Promise<boolean> {
  try {
    const state = deps.registry.get(repo.name);
    if (state?.status !== "ready" || deps.registry.isDirty(repo.name)) return false;
    const loaded = loadBaselineInputs(repo.name, deps);
    if (!loaded.ok || loaded.inputs === null) return false;
    if (state.configFingerprint !== loaded.inputs.fingerprint) return false;
    return state.sha === (await deps.fetchedDefaultBranchCommit(repo));
  } catch (err) {
    logger.warn(
      `Tester baseline ${repo.name}: could not check whether the baseline is current: ${errorMessage(err)}`,
    );
    return false;
  }
}

/**
 * Soft restart: queue a rebuild of each repo's baseline whose commit or config changed. A repo
 * already building or queued is left alone. A repo with active runs is marked dirty instead,
 * so the idle reset rebuilds it once its runs end. Never throws.
 */
export async function startSoftRestartBaselineBuilds(
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): Promise<void> {
  try {
    const builds: Promise<void>[] = [];
    for (const repo of deps.getConfig().repositories) {
      if (deps.registry.get(repo.name)?.status === "building" || deps.queue.isQueued(repo.name)) {
        continue;
      }
      if (deps.activeRunsForRepo(repo.name) > 0) {
        deps.registry.markDirty(repo.name);
        continue;
      }
      if (await baselineIsCurrent(repo, deps)) {
        logger.info(`Tester baseline ${repo.name}: commit and config unchanged; keeping it`);
        continue;
      }
      builds.push(deps.queue.enqueue(repo.name, () => rebuildBaseline(repo.name, deps)));
    }
    await Promise.all(builds);
  } catch (err) {
    logger.warn(`Tester baseline: soft-restart builds failed: ${errorMessage(err)}`);
  }
}

/** Boot: queue a build of every configured repo's baseline. Never throws. */
export async function startBootBaselineBuilds(
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): Promise<void> {
  try {
    await Promise.all(
      deps
        .getConfig()
        .repositories.map((repo) =>
          deps.queue.enqueue(repo.name, () => rebuildBaseline(repo.name, deps)),
        ),
    );
  } catch (err) {
    logger.warn(`Tester baseline: boot builds failed: ${errorMessage(err)}`);
  }
}

/**
 * A shared MySQL or Typesense container was replaced, losing every baseline stored in it: mark
 * each ready baseline failed and dirty, and queue a rebuild for each repo without active runs.
 * A repo whose build is in flight is skipped; that build writes into the new container.
 */
export function invalidateBaselinesFor(
  event: SharedServiceRecreated,
  deps: BaselineRuntimeDeps = defaultBaselineRuntimeDeps,
): void {
  if (event.slotIsolation !== "mysql" && event.slotIsolation !== "typesense") return;
  const error = `Shared service ${event.name} was recreated`;
  for (const repo of deps.getConfig().repositories) {
    if (deps.registry.get(repo.name)?.status !== "ready") continue;
    deps.registry.set(repo.name, { status: "failed", error });
    deps.registry.markDirty(repo.name);
    logger.warn(`Tester baseline ${repo.name}: invalidated, ${error} (${event.container})`);
    if (deps.activeRunsForRepo(repo.name) > 0) continue;
    deps.queue
      .enqueue(repo.name, () => rebuildBaseline(repo.name, deps))
      .catch((err) =>
        logger.warn(`Tester baseline ${repo.name}: rebuild failed: ${errorMessage(err)}`),
      );
  }
}
