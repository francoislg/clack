import type { TesterConfig } from "../config.js";
import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import { getActiveTesterRuns, testerSlotCap } from "./concurrency.js";
import { loadSharedTesterServices } from "./servicesConfig.js";
import { ensureSharedServices, sharedInstancesFor } from "./sharedServices.js";

export interface WarmUpDeps {
  loadSharedTesterServices: typeof loadSharedTesterServices;
  ensureSharedServices: typeof ensureSharedServices;
  activeRunCount: () => number;
  slotCap: () => number;
}

export const defaultWarmUpDeps: WarmUpDeps = {
  loadSharedTesterServices,
  ensureSharedServices,
  activeRunCount: () => getActiveTesterRuns().length,
  slotCap: testerSlotCap,
};

/**
 * Boot-time warm-up of the shared tester services, so the first tester run finds them up.
 * Never throws: a failure is logged and the next run start ensures them again.
 */
export async function warmUpSharedServices(
  tester: TesterConfig | undefined,
  deps: WarmUpDeps = defaultWarmUpDeps,
): Promise<void> {
  if (!tester?.enabled || !tester.dockerProxyUrl) return;
  const loaded = deps.loadSharedTesterServices();
  if (!loaded.ok) {
    logger.warn(`Tester shared services: not warmed up, config is invalid: ${loaded.error}`);
    return;
  }
  const services = loaded.services;
  if (services.length === 0) return;

  const slots = Array.from({ length: deps.slotCap() }, (_, index) => index + 1);
  try {
    const ensured = await deps.ensureSharedServices({
      instances: sharedInstancesFor(services, slots),
      declared: services,
      tester,
      canRecreate: () => deps.activeRunCount() === 0,
    });
    logger.info(
      `Tester shared services: warmed up ${ensured.map((service) => service.host).join(", ")}`,
    );
  } catch (err) {
    logger.warn(`Tester shared services: warm-up failed: ${errorMessage(err)}`);
  }
}
