import { z } from "zod";
import { WORK_KINDS } from "./priority.js";

/** Who owns a unit's next step: still a candidate, the idler, or a human. */
export const UNIT_STAGES = ["candidate", "idler", "human"] as const;
/** One of the unit stages. */
export type UnitStage = (typeof UNIT_STAGES)[number];

/** Whether the idler created a unit's core entry or adopted an existing one. */
export const UNIT_ORIGINS = ["idler", "adopted"] as const;
/** One of the unit origins. */
export type UnitOrigin = (typeof UNIT_ORIGINS)[number];

/**
 * The idler's execution bookkeeping, stored under `plugins.idler` on a core memory entry. Durable
 * knowledge (`what`, `references`) lives on the core entry; only execution state lives here.
 * Permissive defaults so a partial/legacy slice never fails the whole entry.
 */
export const idlerSlotSchema = z.object({
  priority: z.number().default(0),
  open: z.boolean().default(true),
  whereWeAre: z.string().default(""),
  /** Per-reference idempotency cursors, keyed by reference id. */
  cursorsByRefId: z.record(z.string(), z.string()).default({}),
  /**
   * Snapshot of the entry's `updatedAt` taken when the memory scan triaged it as not-idler-work.
   * The entry re-qualifies for the scan once a content write advances `updatedAt` past this value
   * (so it stays ignored while they remain equal). Absent on tracked work units.
   */
  ignoredAt: z.string().optional(),
  /** Who owns the next step: still a candidate, the idler, or a human. */
  stage: z.enum(UNIT_STAGES).optional().catch(undefined),
  /** The last written work kind. */
  kind: z.enum(WORK_KINDS).optional().catch(undefined),
  /** ISO time of the last real progress; the TTL clock. */
  progressAt: z.string().optional().catch(undefined),
  /** Whether the idler created the core entry or adopted an existing one. */
  origin: z.enum(UNIT_ORIGINS).optional().catch(undefined),
  /** Why the unit was closed by expiry. */
  closedReason: z.string().optional().catch(undefined),
  /** Clack repository name of a pull-request unit, so code can read the PR. */
  repo: z.string().optional().catch(undefined),
  /** The pull request as it was when a work fire last picked this unit. */
  lookedAt: z
    .object({
      at: z.string(),
      headSha: z.string(),
      updatedAt: z.string(),
      checks: z.string(),
    })
    .optional()
    .catch(undefined),
  /** Parked by code (nothing changed on its PR), so code revives it when the PR changes. */
  autoParked: z.boolean().optional().catch(undefined),
});

export type IdlerSlot = z.infer<typeof idlerSlotSchema>;

/** Parse a raw `plugins.idler` value into a slice, or null when absent/invalid. */
export function parseSlot(raw: unknown): IdlerSlot | null {
  if (raw === undefined || raw === null) return null;
  const result = idlerSlotSchema.safeParse(raw);
  return result.success ? result.data : null;
}
