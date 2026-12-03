import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from "vitest";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import type {
  ClackPullRequestActivity,
  ClackSdk,
  ClackSdkMemoryData,
  MemoryEntry,
} from "../../plugins-sdk/sdk.js";
import { groomBeforeWork } from "./autoPark.js";
import { appendActivity } from "./activity.js";
import { DEFAULT_CONFIG } from "./config.js";
import { loadLedger, type LedgerUnit } from "./ledger.js";
import { unitView } from "./lifecycle.js";
import { computePriority, type WorkKind } from "./priority.js";
import type { IdlerSlot } from "./slice.js";
import type { IdlerConfig } from "./types.js";

vi.mock("./ledger.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ledger.js")>()),
  loadLedger: vi.fn(),
}));
vi.mock("./activity.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./activity.js")>()),
  appendActivity: vi.fn(),
}));

const NOW = new Date("2026-11-20T03:00:00.000Z");
const LOOKED = "2026-11-20T02:30:00.000Z";
const BEFORE = "2026-11-20T01:00:00.000Z";
const CONFIG: IdlerConfig = { ...DEFAULT_CONFIG, repoAllowlist: ["web"] };

const OPEN_PR: ClackPullRequestActivity = {
  state: "open",
  headSha: "abc",
  updatedAt: "2026-11-20T00:00:00Z",
  checks: "success",
};
const LOOKED_AT = {
  at: LOOKED,
  headSha: "abc",
  updatedAt: "2026-11-20T00:00:00Z",
  checks: "success",
};

function unit(id: string, kind: WorkKind, slot: Partial<IdlerSlot> = {}): LedgerUnit {
  const entry: MemoryEntry = {
    id,
    what: `work on ${id}`,
    why: "y",
    references: [],
    linkedMemories: [],
    createdAt: BEFORE,
    updatedAt: BEFORE,
  };
  const full: IdlerSlot = {
    priority: computePriority({ kind, blocked: slot.stage === "human" }),
    open: true,
    whereWeAre: "",
    cursorsByRefId: {},
    kind,
    stage: "idler",
    progressAt: BEFORE,
    ...slot,
  };
  return { entry, slot: full, view: unitView(entry, full) };
}

describe("groomBeforeWork", () => {
  let sdk: ClackSdk;
  let merge: ReturnType<typeof vi.fn<ClackSdkMemoryData<IdlerSlot>["merge"]>>;
  let activity: MockInstance<ClackSdk["pullRequests"]["activity"]>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
    sdk = createTestClackSdk("idler", "/unused").sdk;
    merge = vi.fn<ClackSdkMemoryData<IdlerSlot>["merge"]>();
    vi.spyOn(sdk.memory, "data").mockReturnValue({ get: vi.fn(), merge });
    activity = vi.spyOn(sdk.pullRequests, "activity").mockResolvedValue(OPEN_PR);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("snapshots the top PR unit's activity on its first look and lets the fire run", async () => {
    vi.mocked(loadLedger).mockResolvedValue([unit("pr:1", "continue")]);

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({ skip: false });
    expect(activity).toHaveBeenCalledWith("web", 1);
    expect(merge).toHaveBeenCalledWith(
      "pr:1",
      { lookedAt: { ...LOOKED_AT, at: NOW.toISOString() } },
      { touch: false },
    );
  });

  it("parks a PR unit unchanged since its last look and moves on to the next unit", async () => {
    vi.mocked(loadLedger).mockResolvedValue([
      unit("pr:1", "continue", { lookedAt: LOOKED_AT }),
      unit("note:2", "review"),
    ]);

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({ skip: false });
    expect(merge).toHaveBeenCalledWith(
      "pr:1",
      expect.objectContaining({ stage: "human", autoParked: true }),
    );
    expect(appendActivity).toHaveBeenCalledWith(
      sdk,
      expect.objectContaining({ kind: "parked", unitKey: "pr:1" }),
    );
  });

  it("skips the fire when every workable unit was parked", async () => {
    vi.mocked(loadLedger).mockResolvedValue([unit("pr:1", "continue", { lookedAt: LOOKED_AT })]);

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({
      skip: true,
      reason: "no workable unit with new activity",
    });
  });

  it("keeps a unit whose PR changed since the last look", async () => {
    vi.mocked(loadLedger).mockResolvedValue([unit("pr:1", "continue", { lookedAt: LOOKED_AT })]);
    activity.mockResolvedValue({ ...OPEN_PR, headSha: "def" });

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({ skip: false });
    expect(merge).not.toHaveBeenCalledWith("pr:1", expect.objectContaining({ stage: "human" }));
  });

  it("keeps an unchanged PR unit that recorded progress since the last look", async () => {
    vi.mocked(loadLedger).mockResolvedValue([
      unit("pr:1", "continue", { lookedAt: LOOKED_AT, progressAt: NOW.toISOString() }),
    ]);

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({ skip: false });
    expect(appendActivity).not.toHaveBeenCalled();
  });

  it("closes a unit whose PR merged", async () => {
    vi.mocked(loadLedger).mockResolvedValue([unit("pr:1", "continue")]);
    activity.mockResolvedValue({ ...OPEN_PR, state: "merged" });

    expect((await groomBeforeWork(sdk, CONFIG)).skip).toBe(true);
    expect(merge).toHaveBeenCalledWith("pr:1", {
      open: false,
      closedReason: "PR merged",
      autoParked: undefined,
    });
    expect(appendActivity).toHaveBeenCalledWith(sdk, expect.objectContaining({ kind: "closed" }));
  });

  it("leaves the top unit to Claude when its PR cannot be read", async () => {
    vi.mocked(loadLedger).mockResolvedValue([unit("pr:1", "continue", { lookedAt: LOOKED_AT })]);
    activity.mockResolvedValue("unknown");

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({ skip: false });
    expect(merge).not.toHaveBeenCalled();
  });

  it("never reads a PR for a non-PR unit, an implement unit, or one with no known repo", async () => {
    const config = { ...CONFIG, repoAllowlist: ["web", "api"] };
    for (const top of [
      unit("note:1", "continue"),
      unit("pr:1", "implement"),
      unit("pr:1", "continue"),
    ]) {
      vi.mocked(loadLedger).mockResolvedValue([top]);
      expect(await groomBeforeWork(sdk, config)).toEqual({ skip: false });
    }
    expect(activity).not.toHaveBeenCalled();
  });

  it("reads the PR in the unit's own repo", async () => {
    const config = { ...CONFIG, repoAllowlist: ["web", "api"] };
    vi.mocked(loadLedger).mockResolvedValue([unit("pr:7", "review", { repo: "api" })]);

    await groomBeforeWork(sdk, config);
    expect(activity).toHaveBeenCalledWith("api", 7);
  });

  it("revives a code-parked unit whose PR changed", async () => {
    vi.mocked(loadLedger).mockResolvedValue([
      unit("pr:1", "continue", { stage: "human", autoParked: true, lookedAt: LOOKED_AT }),
    ]);
    activity.mockResolvedValue({ ...OPEN_PR, updatedAt: "2026-11-20T02:45:00Z" });

    await groomBeforeWork(sdk, CONFIG);
    expect(merge).toHaveBeenCalledWith("pr:1", {
      stage: "idler",
      priority: computePriority({ kind: "continue", freshInput: true }),
      progressAt: NOW.toISOString(),
      autoParked: undefined,
    });
  });

  it("leaves a code-parked unit parked while its PR is unchanged", async () => {
    vi.mocked(loadLedger).mockResolvedValue([
      unit("pr:1", "continue", { stage: "human", autoParked: true, lookedAt: LOOKED_AT }),
    ]);

    expect(await groomBeforeWork(sdk, CONFIG)).toEqual({
      skip: true,
      reason: "no workable unit with new activity",
    });
    expect(merge).not.toHaveBeenCalled();
  });
});
