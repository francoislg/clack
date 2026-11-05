import { createHash } from "node:crypto";
import type { SharedTesterServiceSpec, TesterBaseline } from "../servicesConfig.js";
import { canonicalJson, settingsFingerprint } from "../sharedServices.js";

/**
 * sha256 over a repo's parsed baseline declaration and the settings fingerprint of each shared
 * service it uses. A baseline built from a different fingerprint is out of date.
 */
export function baselineConfigFingerprint(
  baseline: TesterBaseline,
  shared: SharedTesterServiceSpec[],
): string {
  const services = shared.map((spec) => `${spec.name}:${settingsFingerprint(spec)}`).sort();
  return createHash("sha256").update(canonicalJson({ baseline, services })).digest("hex");
}
