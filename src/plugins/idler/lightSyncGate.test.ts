import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import type { ClackSdk, MemoryEntry } from "../../plugins-sdk/sdk.js";
import { lightSyncFireDecision } from "./lightSyncGate.js";
import { DEFAULT_CONFIG, loadConfig } from "./config.js";
import type { IdlerSlot } from "./slice.js";
import type { IdlerConfig } from "./types.js";

vi.mock("./config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config.js")>()),
  loadConfig: vi.fn(),
}));

const NOW = new Date("2026-11-20T15:00:00.000Z");
const RECENT = "2026-11-20T10:00:00.000Z";
const OLD = "2026-11-18T10:00:00.000Z";

const CONFIG: IdlerConfig = { ...DEFAULT_CONFIG, repoAllowlist: ["acme/web"] };

function entry(o: { updatedAt: string; idler?: Partial<IdlerSlot> }): MemoryEntry {
  return {
    id: "note:1",
    what: "w",
    why: "y",
    references: [],
    linkedMemories: [],
    createdAt: OLD,
    updatedAt: o.updatedAt,
    ...(o.idler && { plugins: { idler: o.idler } }),
  };
}

describe("lightSyncFireDecision", () => {
  let sdk: ClackSdk;
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    sdk = createTestClackSdk("idler", "/unused").sdk;
    vi.mocked(loadConfig).mockResolvedValue(CONFIG);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets the fire run when a recent entry has no idler slot", async () => {
    vi.spyOn(sdk.memory, "list").mockResolvedValue([entry({ updatedAt: RECENT })]);
    expect(await lightSyncFireDecision(sdk)).toEqual({ skip: false });
  });

  it("lets the fire run when an ignored entry changed since it was ignored", async () => {
    vi.spyOn(sdk.memory, "list").mockResolvedValue([
      entry({ updatedAt: RECENT, idler: { ignoredAt: OLD, open: false } }),
    ]);
    expect(await lightSyncFireDecision(sdk)).toEqual({ skip: false });
  });

  it("skips when recent entries are tracked units or unchanged ignored entries", async () => {
    vi.spyOn(sdk.memory, "list").mockResolvedValue([
      entry({ updatedAt: RECENT, idler: { open: true, kind: "continue" } }),
      entry({ updatedAt: RECENT, idler: { ignoredAt: RECENT, open: false } }),
    ]);
    expect(await lightSyncFireDecision(sdk)).toEqual({
      skip: true,
      reason: "no new or changed memory entries to triage",
    });
  });

  it("skips when the only candidate is older than the light window", async () => {
    vi.spyOn(sdk.memory, "list").mockResolvedValue([entry({ updatedAt: OLD })]);
    expect((await lightSyncFireDecision(sdk)).skip).toBe(true);
  });

  it("skips without reading memory when memory triage is disabled", async () => {
    vi.mocked(loadConfig).mockResolvedValue({
      ...CONFIG,
      sources: { ...CONFIG.sources, scanMemory: false },
    });
    const list = vi.spyOn(sdk.memory, "list");
    expect(await lightSyncFireDecision(sdk)).toEqual({
      skip: true,
      reason: "memory triage is disabled",
    });
    expect(list).not.toHaveBeenCalled();
  });

  it("skips when no repo is allowlisted", async () => {
    vi.mocked(loadConfig).mockResolvedValue({ ...CONFIG, repoAllowlist: [] });
    expect(await lightSyncFireDecision(sdk)).toEqual({
      skip: true,
      reason: "no allowlisted repos",
    });
  });

  it("lets the fire run when the config fails to load", async () => {
    vi.mocked(loadConfig).mockRejectedValue(new Error("bad config"));
    expect(await lightSyncFireDecision(sdk)).toEqual({ skip: false });
  });
});
