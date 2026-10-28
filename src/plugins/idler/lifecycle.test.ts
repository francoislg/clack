import { describe, it, expect } from "vitest";
import {
  DEFAULT_TTL_DAYS,
  EXPIRY_REASONS,
  bandFor,
  findExpired,
  stageFor,
  unitView,
  type UnitView,
} from "./lifecycle.js";
import { idlerSlotSchema } from "./slice.js";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");

function view(overrides: Partial<UnitView> = {}): UnitView {
  return {
    id: "u1",
    open: true,
    priority: 200,
    stage: "idler",
    kind: "implement",
    progressAt: NOW.toISOString(),
    origin: "idler",
    ...overrides,
  };
}

function ago(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

describe("stageFor", () => {
  it.each([
    ["continue", "idler"],
    ["triage", "candidate"],
    ["implement", "idler"],
    ["review", "idler"],
    ["none", "candidate"],
  ] as const)("maps %s unblocked to %s", (kind, stage) => {
    expect(stageFor(kind, false)).toBe(stage);
    expect(stageFor(kind, undefined)).toBe(stage);
  });

  it.each(["continue", "triage", "implement", "review", "none"] as const)(
    "maps %s blocked to human",
    (kind) => {
      expect(stageFor(kind, true)).toBe("human");
    },
  );
});

describe("bandFor", () => {
  it.each([
    [-1001, "none", "human"],
    [-1, "continue", "human"],
    [-700, "triage", "human"],
    [0, "none", "candidate"],
    [99, "none", "candidate"],
    [100, "review", "idler"],
    [199, "review", "idler"],
    [200, "implement", "idler"],
    [299, "implement", "idler"],
    [300, "triage", "candidate"],
    [399, "triage", "candidate"],
    [400, "continue", "idler"],
    [450, "continue", "idler"],
  ] as const)("maps %d to %s/%s", (priority, kind, stage) => {
    expect(bandFor(priority)).toEqual({ kind, stage });
  });
});

describe("unitView", () => {
  const entry = { id: "e1", updatedAt: "2026-06-10T00:00:00.000Z" };

  it("derives stage, kind, progressAt and origin for a legacy slot", () => {
    const slot = idlerSlotSchema.parse({ priority: 300, open: true });
    expect(unitView(entry, slot)).toEqual({
      id: "e1",
      open: true,
      priority: 300,
      stage: "candidate",
      kind: "triage",
      progressAt: "2026-06-10T00:00:00.000Z",
      origin: "adopted",
    });
  });

  it("uses the stored values of a full slot", () => {
    const slot = idlerSlotSchema.parse({
      priority: 300,
      open: false,
      stage: "human",
      kind: "review",
      progressAt: "2026-06-15T00:00:00.000Z",
      origin: "idler",
    });
    expect(unitView(entry, slot)).toEqual({
      id: "e1",
      open: false,
      priority: 300,
      stage: "human",
      kind: "review",
      progressAt: "2026-06-15T00:00:00.000Z",
      origin: "idler",
    });
  });
});

describe("findExpired", () => {
  it("does not expire a unit exactly at its TTL", () => {
    const unit = view({ progressAt: ago(DEFAULT_TTL_DAYS.idler * DAY_MS) });
    expect(findExpired([unit], NOW, DEFAULT_TTL_DAYS)).toEqual([]);
  });

  it("expires a unit one ms past its TTL", () => {
    const unit = view({ progressAt: ago(DEFAULT_TTL_DAYS.idler * DAY_MS + 1) });
    expect(findExpired([unit], NOW, DEFAULT_TTL_DAYS)).toEqual([
      { id: "u1", stage: "idler", reason: EXPIRY_REASONS.idler },
    ]);
  });

  it("never expires a closed unit", () => {
    const unit = view({ open: false, progressAt: ago(100 * DAY_MS) });
    expect(findExpired([unit], NOW, DEFAULT_TTL_DAYS)).toEqual([]);
  });

  it("never expires a unit with an unparseable progressAt", () => {
    const unit = view({ progressAt: "not a date" });
    expect(findExpired([unit], NOW, DEFAULT_TTL_DAYS)).toEqual([]);
  });

  it("returns each stage's reason, in input order", () => {
    const old = ago(100 * DAY_MS);
    const units = [
      view({ id: "h", stage: "human", progressAt: old }),
      view({ id: "c", stage: "candidate", progressAt: old }),
      view({ id: "i", stage: "idler", progressAt: old }),
    ];
    expect(findExpired(units, NOW, DEFAULT_TTL_DAYS)).toEqual([
      { id: "h", stage: "human", reason: "no human activity" },
      { id: "c", stage: "candidate", reason: "never triaged" },
      { id: "i", stage: "idler", reason: "idler could not advance it" },
    ]);
  });

  it("honors a custom ttlDays", () => {
    const unit = view({ stage: "human", progressAt: ago(2 * DAY_MS) });
    expect(findExpired([unit], NOW, DEFAULT_TTL_DAYS)).toEqual([]);
    expect(findExpired([unit], NOW, { candidate: 7, idler: 7, human: 1 })).toEqual([
      { id: "u1", stage: "human", reason: EXPIRY_REASONS.human },
    ]);
  });
});
