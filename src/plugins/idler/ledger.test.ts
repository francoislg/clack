import { describe, it } from "vitest";
import assert from "node:assert/strict";
import type { MemoryEntry } from "../../plugins-sdk/sdk.js";
import { countOpenByStage, isWorkable, type LedgerUnit } from "./ledger.js";
import { unitView } from "./lifecycle.js";
import { idlerSlotSchema, type IdlerSlot } from "./slice.js";

function unit(id: string, slotInput: Partial<IdlerSlot>): LedgerUnit {
  const entry: MemoryEntry = {
    id,
    what: id,
    why: "",
    references: [],
    linkedMemories: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const slot = idlerSlotSchema.parse(slotInput);
  return { entry, slot, view: unitView(entry, slot) };
}

describe("countOpenByStage", () => {
  it("counts open units per stage with every key present", () => {
    const counts = countOpenByStage([
      unit("a", { stage: "idler" }),
      unit("b", { stage: "idler" }),
      unit("c", { stage: "human" }),
      unit("d", { stage: "candidate", open: false }),
    ]);
    assert.deepEqual(counts, { candidate: 0, idler: 2, human: 1 });
  });

  it("returns zeros for no units", () => {
    assert.deepEqual(countOpenByStage([]), { candidate: 0, idler: 0, human: 0 });
  });
});

describe("isWorkable", () => {
  it("is true for open candidate and idler units", () => {
    assert.equal(isWorkable(unit("a", { stage: "candidate" })), true);
    assert.equal(isWorkable(unit("b", { stage: "idler" })), true);
  });

  it("is false for human or closed units", () => {
    assert.equal(isWorkable(unit("a", { stage: "human" })), false);
    assert.equal(isWorkable(unit("b", { stage: "idler", open: false })), false);
  });

  it("derives a human stage from a blocked priority band", () => {
    assert.equal(isWorkable(unit("a", { priority: -600 })), false);
  });
});
