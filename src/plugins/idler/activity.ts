import { z } from "zod";
import type { ClackSdk } from "../../plugins-sdk/sdk.js";

/** The SDK surface activity I/O needs — narrowed so tests can supply a plain fake. */
export type ActivitySdk = Pick<ClackSdk, "readFile" | "writeFile">;

const ACTIVITY_PATH = "activity.json";

/**
 * The kinds core writes when a change the idler staged ends, or never starts because its code
 * channel's worker was busy (`change_busy`); Claude never writes them.
 */
export const CHANGE_OUTCOME_KINDS = [
  "change_succeeded",
  "change_failed",
  "change_refused",
  "change_busy",
] as const;

/** The kind core writes when a change the idler staged opens its code channel and starts. */
export const CHANGE_STARTED_KIND = "change_started";

const entrySchema = z.object({
  /** ISO timestamp the action was logged (caller-stamped — scripts have no clock). */
  at: z.string(),
  kind: z.enum([
    "pr_opened",
    "comments_addressed",
    "review",
    "approval",
    "parked",
    "failure",
    "expired",
    "closed",
    CHANGE_STARTED_KIND,
    ...CHANGE_OUTCOME_KINDS,
  ]),
  /** Unit key the action relates to, when applicable. */
  unitKey: z.string().optional(),
  /** One-line human-readable detail for the digest (PR url, reason parked, error, …). */
  detail: z.string(),
  /** The change's open code channel, on change_* entries whose branch has one. */
  codeChannelId: z.string().optional(),
});

const activitySchema = z.object({
  entries: z.array(entrySchema).default([]),
  /**
   * Epoch ms when the log was last cleared (the start of the current digest window), stamped
   * from the server clock.
   */
  windowStart: z.number().optional(),
});

export type IdlerActivityEntry = z.infer<typeof entrySchema>;
export type IdlerActivity = z.infer<typeof activitySchema>;

/** Graceful reader — malformed/missing log reads as empty (never throws). */
export async function loadActivity(sdk: ActivitySdk): Promise<IdlerActivity> {
  const raw = await sdk.readFile(ACTIVITY_PATH);
  if (raw === null) return { entries: [] };
  try {
    const result = activitySchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : { entries: [] };
  } catch {
    return { entries: [] };
  }
}

let writeChain: Promise<unknown> = Promise.resolve();

/** Runs activity-file writes one at a time, so concurrent appends never drop each other's entries. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => undefined);
  return run;
}

export async function appendActivity(sdk: ActivitySdk, entry: IdlerActivityEntry): Promise<void> {
  await appendActivities(sdk, [entry]);
}

/** Append several entries with one read and one write; no-op when `entries` is empty. */
export async function appendActivities(
  sdk: ActivitySdk,
  entries: IdlerActivityEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await serialized(async () => {
    const current = await loadActivity(sdk);
    const next: IdlerActivity = { ...current, entries: [...current.entries, ...entries] };
    await sdk.writeFile(ACTIVITY_PATH, JSON.stringify(next, null, 2));
  });
}

/** Clear the log once the summary has consumed it, starting the next window now. */
export async function clearActivity(sdk: ActivitySdk): Promise<void> {
  await serialized(async () => {
    const next: IdlerActivity = { entries: [], windowStart: Date.now() };
    await sdk.writeFile(ACTIVITY_PATH, JSON.stringify(next, null, 2));
  });
}
