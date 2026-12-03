import type {
  ClackPullRequestActivity,
  ClackSdk,
  CronFireDecision,
} from "../../plugins-sdk/sdk.js";
import { appendActivity } from "./activity.js";
import { isWorkable, loadLedger, type LedgerUnit } from "./ledger.js";
import { computePriority } from "./priority.js";
import { idlerSlotSchema, type IdlerSlot } from "./slice.js";
import type { IdlerConfig } from "./types.js";

const PR_UNIT_ID = /^pr:(\d+)$/;

/** Unit kinds whose next step depends only on activity on their pull request. */
const PR_DRIVEN_KINDS: ReadonlySet<string> = new Set(["continue", "review"]);

type LookedAt = NonNullable<IdlerSlot["lookedAt"]>;

/** The pull request a unit tracks, when code can read it: a `pr:<n>` unit with a known repo. */
function pullRequestOf(
  unit: LedgerUnit,
  config: IdlerConfig,
): { repo: string; number: number } | null {
  const match = PR_UNIT_ID.exec(unit.entry.id);
  if (!match) return null;
  const repo =
    unit.slot.repo ?? (config.repoAllowlist.length === 1 ? config.repoAllowlist[0] : undefined);
  return repo ? { repo, number: Number(match[1]) } : null;
}

function unchanged(activity: ClackPullRequestActivity, lookedAt: LookedAt): boolean {
  return (
    activity.headSha === lookedAt.headSha &&
    activity.updatedAt === lookedAt.updatedAt &&
    activity.checks === lookedAt.checks
  );
}

function snapshot(activity: ClackPullRequestActivity, at: string): LookedAt {
  const { headSha, updatedAt, checks } = activity;
  return { at, headSha, updatedAt, checks };
}

async function closeFinished(
  sdk: ClackSdk,
  unit: LedgerUnit,
  state: "merged" | "closed",
  at: string,
): Promise<void> {
  const reason = `PR ${state}`;
  await sdk.memory.data(idlerSlotSchema).merge(unit.entry.id, {
    open: false,
    closedReason: reason,
    autoParked: undefined,
  });
  await appendActivity(sdk, {
    at,
    kind: "closed",
    unitKey: unit.entry.id,
    detail: `${unit.entry.what ?? unit.entry.id} — ${reason}`,
  });
}

/** Revive the units code parked whose pull request has changed since; close the finished ones. */
async function reviveChanged(
  sdk: ClackSdk,
  units: LedgerUnit[],
  config: IdlerConfig,
  at: string,
): Promise<void> {
  for (const unit of units) {
    if (!unit.slot.open || !unit.slot.autoParked || !unit.slot.lookedAt) continue;
    const pr = pullRequestOf(unit, config);
    if (!pr) continue;
    const activity = await sdk.pullRequests.activity(pr.repo, pr.number);
    if (activity === "unknown") continue;
    if (activity.state !== "open") {
      await closeFinished(sdk, unit, activity.state, at);
      continue;
    }
    if (unchanged(activity, unit.slot.lookedAt)) continue;
    const kind = unit.slot.kind ?? "continue";
    await sdk.memory.data(idlerSlotSchema).merge(unit.entry.id, {
      stage: "idler",
      priority: computePriority({ kind, freshInput: true }),
      progressAt: at,
      autoParked: undefined,
    });
    sdk.logger.info(`revived ${unit.entry.id}: its PR changed since it was parked`);
  }
}

async function park(sdk: ClackSdk, unit: LedgerUnit, lookedAt: LookedAt, at: string) {
  const kind = unit.slot.kind ?? "continue";
  await sdk.memory.data(idlerSlotSchema).merge(unit.entry.id, {
    stage: "human",
    priority: computePriority({ kind, blocked: true }),
    progressAt: at,
    autoParked: true,
  });
  await appendActivity(sdk, {
    at,
    kind: "parked",
    unitKey: unit.entry.id,
    detail: `${unit.entry.what ?? unit.entry.id} — no new commits, reviews or CI changes since ${lookedAt.at}`,
  });
}

/**
 * Grooming decided in code before the work fire opens a Claude session. Revives parked pull
 * request units whose PR changed, then walks the workable units in the work fire's order: a unit
 * whose PR merged or closed is closed, and one whose PR is unchanged since the last fire picked it,
 * with no progress recorded since, is parked. The first unit left is the one Claude will work; a
 * pull-request unit gets a snapshot of its PR for the next fire to compare. Skips the fire when no
 * workable unit remains. A unit code cannot read (no repo, unreadable PR) is left to Claude.
 */
export async function groomBeforeWork(
  sdk: ClackSdk,
  config: IdlerConfig,
): Promise<CronFireDecision> {
  const at = new Date().toISOString();
  await reviveChanged(sdk, await loadLedger(sdk), config, at);

  const workable = (await loadLedger(sdk))
    .filter(isWorkable)
    .sort((a, b) => b.slot.priority - a.slot.priority);
  for (const unit of workable) {
    const pr = PR_DRIVEN_KINDS.has(unit.view.kind) ? pullRequestOf(unit, config) : null;
    if (!pr) return { skip: false };
    const activity = await sdk.pullRequests.activity(pr.repo, pr.number);
    if (activity === "unknown") return { skip: false };
    if (activity.state !== "open") {
      await closeFinished(sdk, unit, activity.state, at);
      continue;
    }
    const { lookedAt, progressAt } = unit.slot;
    if (lookedAt && unchanged(activity, lookedAt) && (progressAt ?? "") <= lookedAt.at) {
      await park(sdk, unit, lookedAt, at);
      continue;
    }
    await sdk.memory
      .data(idlerSlotSchema)
      .merge(unit.entry.id, { lookedAt: snapshot(activity, at) }, { touch: false });
    return { skip: false };
  }
  return { skip: true, reason: "no workable unit with new activity" };
}
