/**
 * A unit's stage says who owns the next step. Each stage has a TTL measured from `progressAt`.
 * This module is the pure classification and expiry logic.
 */
import type { MemoryEntry } from "../../plugins-sdk/sdk.js";
import { BLOCKED_SINK, KIND_WEIGHT, WORK_KINDS, type WorkKind } from "./priority.js";
import type { IdlerSlot, UnitOrigin, UnitStage } from "./slice.js";

export interface TtlDays {
  candidate: number;
  idler: number;
  human: number;
}

export const DEFAULT_TTL_DAYS: TtlDays = { candidate: 7, idler: 7, human: 14 };

export const EXPIRY_REASONS: Record<UnitStage, string> = {
  candidate: "never triaged",
  idler: "idler could not advance it",
  human: "no human activity",
};

export const DAY_MS = 86_400_000;

export function stageFor(kind: WorkKind, blocked: boolean | undefined): UnitStage {
  if (blocked) return "human";
  if (kind === "triage" || kind === "none") return "candidate";
  return "idler";
}

function kindBand(priority: number): WorkKind {
  const byWeight = [...WORK_KINDS].sort((a, b) => KIND_WEIGHT[b] - KIND_WEIGHT[a]);
  return byWeight.find((kind) => KIND_WEIGHT[kind] <= priority) ?? "none";
}

export function bandFor(priority: number): { kind: WorkKind; stage: UnitStage } {
  if (priority < 0) return { kind: kindBand(priority + BLOCKED_SINK), stage: "human" };
  const kind = kindBand(priority);
  return { kind, stage: stageFor(kind, false) };
}

export function stageOf(slot: IdlerSlot): UnitStage {
  return slot.stage ?? bandFor(slot.priority).stage;
}

export interface UnitView {
  id: string;
  open: boolean;
  priority: number;
  stage: UnitStage;
  kind: WorkKind;
  progressAt: string;
  origin: UnitOrigin;
}

export function unitView(entry: Pick<MemoryEntry, "id" | "updatedAt">, slot: IdlerSlot): UnitView {
  return {
    id: entry.id,
    open: slot.open,
    priority: slot.priority,
    stage: stageOf(slot),
    kind: slot.kind ?? bandFor(slot.priority).kind,
    progressAt: slot.progressAt ?? entry.updatedAt,
    origin: slot.origin ?? "adopted",
  };
}

export interface ExpiredUnit {
  id: string;
  stage: UnitStage;
  reason: string;
}

export function findExpired(units: UnitView[], now: Date, ttlDays: TtlDays): ExpiredUnit[] {
  const expired: ExpiredUnit[] = [];
  for (const unit of units) {
    if (unit.open !== true) continue;
    const progress = Date.parse(unit.progressAt);
    if (Number.isNaN(progress)) continue;
    if (now.getTime() - progress > ttlDays[unit.stage] * DAY_MS) {
      expired.push({ id: unit.id, stage: unit.stage, reason: EXPIRY_REASONS[unit.stage] });
    }
  }
  return expired;
}
