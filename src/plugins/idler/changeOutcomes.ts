import type { ClackSdk, CronFireDecision, PluginChangeOutcome } from "../../plugins-sdk/sdk.js";
import { appendActivity, type IdlerActivityEntry } from "./activity.js";
import { evaluateBreaker, loadBreakerState, recordProductive } from "./breaker.js";
import { loadConfig } from "./config.js";
import { groomBeforeWork } from "./autoPark.js";

/**
 * The work fire's gate: skips the fire before Claude runs when the night breaker is tripped, then
 * grooms the ledger in code (`groomBeforeWork`). A config load error never blocks the fire.
 */
export async function workFireDecision(sdk: ClackSdk): Promise<CronFireDecision> {
  let config;
  try {
    config = await loadConfig(sdk);
  } catch {
    return { skip: false };
  }
  const state = await loadBreakerState(sdk);
  const breaker = evaluateBreaker(config, state, new Date());
  if (breaker?.tripped) {
    return {
      skip: true,
      reason: `night breaker tripped (${breaker.consecutiveEmpty} consecutive empty fires)`,
    };
  }
  return groomBeforeWork(sdk, config);
}

const OUTCOME_KINDS: Record<PluginChangeOutcome["status"], IdlerActivityEntry["kind"]> = {
  started: "change_started",
  succeeded: "change_succeeded",
  failed: "change_failed",
  errored: "change_failed",
  refused: "change_refused",
  busy: "change_busy",
};

/**
 * Log an idler-requested change's start (its code channel opened) and how it ended; a succeeded
 * change (a PR landed) is productive.
 */
export async function recordChangeOutcome(
  sdk: ClackSdk,
  outcome: PluginChangeOutcome,
): Promise<void> {
  const { codeChannelId } = outcome;
  const channel = codeChannelId ? ` (channel: <#${codeChannelId}>)` : "";
  await appendActivity(sdk, {
    at: new Date().toISOString(),
    kind: OUTCOME_KINDS[outcome.status],
    detail: `${outcome.repo} ${outcome.branch}: ${outcome.prUrl ?? outcome.error ?? outcome.status}${channel}`,
    ...(codeChannelId && { codeChannelId }),
  });
  if (outcome.status === "succeeded") {
    await recordProductive(sdk);
  }
}
