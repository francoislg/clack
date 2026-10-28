import type { ClackSdk, MemoryEntry } from "../../plugins-sdk/sdk.js";
import { unitView, type UnitView } from "./lifecycle.js";
import { parseSlot, type IdlerSlot, type UnitStage } from "./slice.js";

export interface LedgerUnit {
  entry: MemoryEntry;
  slot: IdlerSlot;
  view: UnitView;
}

/** Every memory entry carrying an idler slice, with its read-time unit view. */
export async function loadLedger(sdk: Pick<ClackSdk, "memory">): Promise<LedgerUnit[]> {
  const entries = await sdk.memory.list();
  const units: LedgerUnit[] = [];
  for (const entry of entries) {
    const slot = parseSlot(entry.plugins?.idler);
    if (!slot) continue;
    units.push({ entry, slot, view: unitView(entry, slot) });
  }
  return units;
}

/** Open units counted by stage; every stage key is present. */
export function countOpenByStage(units: LedgerUnit[]): Record<UnitStage, number> {
  const counts: Record<UnitStage, number> = { candidate: 0, idler: 0, human: 0 };
  for (const unit of units) {
    if (unit.slot.open) counts[unit.view.stage] += 1;
  }
  return counts;
}

/** An open unit whose next step is not a human's. */
export function isWorkable(unit: LedgerUnit): boolean {
  return unit.slot.open && unit.view.stage !== "human";
}
