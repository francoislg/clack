import { snapshotRunningChanges } from "../changes/activeState.js";
import { getConfig } from "../config.js";
import { getActiveTesterRuns } from "../tester/concurrency.js";
import { resolveServiceAccess } from "./access.js";
import { loadRepoServices } from "./config.js";
import { ensureRepoServices, type RepoServiceStatus } from "./lifecycle.js";

export interface PrepareRepoServicesDeps {
  loadRepoServices: typeof loadRepoServices;
  ensureRepoServices: typeof ensureRepoServices;
  resolveServiceAccess: typeof resolveServiceAccess;
  getConfig: typeof getConfig;
  snapshotRunningChanges: typeof snapshotRunningChanges;
  getActiveTesterRuns: typeof getActiveTesterRuns;
}

export const defaultPrepareRepoServicesDeps: PrepareRepoServicesDeps = {
  loadRepoServices,
  ensureRepoServices,
  resolveServiceAccess,
  getConfig,
  snapshotRunningChanges,
  getActiveTesterRuns,
};

/** Ensures the repository's declared services for a run; null when it declares none. */
export async function prepareRepoServices(
  repoName: string,
  ownSessionId: string,
  deps: PrepareRepoServicesDeps = defaultPrepareRepoServicesDeps,
): Promise<RepoServiceStatus[] | null> {
  const loaded = deps.loadRepoServices(repoName);
  if (!loaded.ok) {
    return [{ name: "services.json", image: "", ready: false, reason: loaded.error }];
  }
  const services = loaded.services;
  if (services === null) return null;

  const tester = deps.getConfig().tester;
  const isRepoIdle = (): boolean =>
    !deps.snapshotRunningChanges().changes.some((change) => change.repo === repoName) &&
    !deps
      .getActiveTesterRuns()
      .some((run) => run.repo === repoName && run.sessionId !== ownSessionId);

  return deps.ensureRepoServices({
    repoName,
    services,
    tester,
    access: deps.resolveServiceAccess(tester),
    isRepoIdle,
  });
}

/** Declared memory of the repository's repo services; 0 when none or the file is invalid. */
export function repoServicesMemoryMb(
  repoName: string,
  deps: Pick<PrepareRepoServicesDeps, "loadRepoServices"> = defaultPrepareRepoServicesDeps,
): number {
  const loaded = deps.loadRepoServices(repoName);
  if (!loaded.ok || loaded.services === null) return 0;
  return loaded.services.reduce((total, service) => total + service.memoryMb, 0);
}
