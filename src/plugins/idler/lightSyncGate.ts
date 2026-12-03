import type { ClackSdk, CronFireDecision, MemoryEntry } from "../../plugins-sdk/sdk.js";
import { loadConfig } from "./config.js";
import { parseSlot } from "./slice.js";

/** The light sync's reading window, the same `since_hours` its prompt passes to recall. */
const LIGHT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the light sync would triage this entry: it has no idler slot, or it was ignored and
 * has changed since. A tracked unit or an unchanged ignored entry is skipped.
 */
function isTriageCandidate(entry: MemoryEntry): boolean {
  const slot = parseSlot(entry.plugins?.idler);
  if (!slot) return true;
  return slot.ignoredAt !== undefined && slot.ignoredAt !== entry.updatedAt;
}

/**
 * The light sync's gate: skips the fire before Claude runs when no memory entry updated in its
 * window is a triage candidate, or when the fire has nothing to triage for. A config load error
 * never blocks the fire.
 */
export async function lightSyncFireDecision(sdk: ClackSdk): Promise<CronFireDecision> {
  let config;
  try {
    config = await loadConfig(sdk);
  } catch {
    return { skip: false };
  }
  if (!config.sources.scanMemory) return { skip: true, reason: "memory triage is disabled" };
  if (config.repoAllowlist.length === 0) return { skip: true, reason: "no allowlisted repos" };

  const since = Date.now() - LIGHT_WINDOW_MS;
  const entries = await sdk.memory.list();
  const hasCandidate = entries.some(
    (e) => Date.parse(e.updatedAt) >= since && isTriageCandidate(e),
  );
  return hasCandidate
    ? { skip: false }
    : { skip: true, reason: "no new or changed memory entries to triage" };
}
