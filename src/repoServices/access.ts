import { existsSync } from "node:fs";
import type { TesterConfig } from "../config.js";

export type ServiceAccess = "network" | "loopback";

export interface ServiceAccessDeps {
  existsSync: (path: string) => boolean;
}

export const defaultServiceAccessDeps: ServiceAccessDeps = { existsSync };

/** The configured access mode, or `network` inside a container (`/.dockerenv`) and `loopback` on the host. */
export function resolveServiceAccess(
  tester: TesterConfig | undefined,
  deps: ServiceAccessDeps = defaultServiceAccessDeps,
): ServiceAccess {
  if (tester?.serviceAccess) return tester.serviceAccess;
  return deps.existsSync("/.dockerenv") ? "network" : "loopback";
}
