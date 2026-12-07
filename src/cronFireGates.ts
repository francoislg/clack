// Fire-gate registry for plugin-managed cron jobs. A plugin registers one gate per
// (owner, specKey); the scheduler asks it, right before a fire, whether to skip.

/** What a fire gate decides for one fire of a plugin-managed cron job. */
export type CronFireDecision = { skip: false } | { skip: true; reason: string };

/** What the scheduler tells a fire gate about the fire it is deciding. */
export interface CronFireContext {
  /** The missed slot this fire replays; absent for an on-time fire. */
  replayOf?: Date;
}

export type CronFireGate = (
  context: CronFireContext,
) => Promise<CronFireDecision> | CronFireDecision;

const gates = new Map<string, CronFireGate>();

function gateKey(ownerKey: string, specKey: string): string {
  return JSON.stringify([ownerKey, specKey]);
}

/**
 * Register the fire gate for `specKey` under `ownerKey` (the plugin name). One gate per
 * (owner, specKey): registering again replaces the previous gate.
 */
export function registerCronFireGate(
  ownerKey: string,
  specKey: string,
  handler: CronFireGate,
): void {
  gates.set(gateKey(ownerKey, specKey), handler);
}

/** The gate registered for (owner, specKey), or `undefined` when none is. */
export function getCronFireGate(ownerKey: string, specKey: string): CronFireGate | undefined {
  return gates.get(gateKey(ownerKey, specKey));
}

/**
 * Drop every registered gate. Called from the soft-restart cache-reset path so the
 * re-initialized plugin generation registers fresh gates.
 */
export function clearCronFireGates(): void {
  gates.clear();
}
