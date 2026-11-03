import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import type { Config } from "../config.js";
import {
  tryAcquireTesterSlot,
  releaseTesterSlot,
  getActiveTesterRuns,
  testerSlotCap,
} from "./concurrency.js";

const getConfigMock = vi.hoisted(() => vi.fn());
vi.mock("../config.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../config.js")>();
  return { ...original, getConfig: () => getConfigMock() };
});

function configWithCap(maxConcurrent?: number): Partial<Config> {
  return {
    tester: {
      enabled: true,
      sidecarUrl: "http://sidecar/mcp",
      recordingsDir: "/recordings",
      ...(maxConcurrent !== undefined && { maxConcurrent }),
    },
  };
}

describe("tester concurrency slots", () => {
  beforeEach(() => {
    for (const run of getActiveTesterRuns()) {
      releaseTesterSlot(run.sessionId);
    }
    getConfigMock.mockReturnValue(configWithCap());
  });

  function acquire(sessionId: string, repo = "r", exclusiveRepo = false): number | null {
    return tryAcquireTesterSlot({ sessionId, repo, branch: `b-${sessionId}`, exclusiveRepo });
  }

  it("caps at 1 by default and rejects the second run", () => {
    assert.equal(testerSlotCap(), 1);
    assert.equal(acquire("s1"), 1);
    assert.equal(acquire("s2"), null);
  });

  it("frees the slot on release", () => {
    acquire("s1");
    releaseTesterSlot("s1");
    assert.equal(acquire("s2"), 1);
  });

  it("honors a configured cap above 1", () => {
    getConfigMock.mockReturnValue(configWithCap(2));
    assert.equal(testerSlotCap(), 2);
    assert.equal(acquire("s1"), 1);
    assert.equal(acquire("s2"), 2);
    assert.equal(acquire("s3"), null);
  });

  it("hands out the lowest free slot", () => {
    getConfigMock.mockReturnValue(configWithCap(3));
    assert.equal(acquire("s1"), 1);
    assert.equal(acquire("s2"), 2);
  });

  it("reuses a released slot", () => {
    getConfigMock.mockReturnValue(configWithCap(3));
    assert.equal(acquire("s1"), 1);
    assert.equal(acquire("s2"), 2);
    releaseTesterSlot("s1");
    assert.equal(acquire("s3"), 1);
  });

  it("returns null at the cap", () => {
    getConfigMock.mockReturnValue(configWithCap(2));
    acquire("s1", "a");
    acquire("s2", "b");
    assert.equal(acquire("s3", "c"), null);
  });

  it("refuses an exclusive repo while another run for that repo is active", () => {
    getConfigMock.mockReturnValue(configWithCap(3));
    assert.equal(acquire("s1", "app"), 1);
    assert.equal(acquire("s2", "app", true), null);
    assert.equal(acquire("s3", "other", true), 2);
  });

  it("refuses a non-exclusive request when the active run for that repo is exclusive", () => {
    getConfigMock.mockReturnValue(configWithCap(3));
    assert.equal(acquire("s1", "app", true), 1);
    assert.equal(acquire("s2", "app"), null);
  });

  it("accepts two non-exclusive runs of the same repo", () => {
    getConfigMock.mockReturnValue(configWithCap(3));
    assert.equal(acquire("s1", "app"), 1);
    assert.equal(acquire("s2", "app"), 2);
  });

  it("exposes active runs for the Home Tab", () => {
    tryAcquireTesterSlot({
      sessionId: "s1",
      repo: "my-repo",
      branch: "feature/x",
      exclusiveRepo: true,
    });
    const runs = getActiveTesterRuns();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].repo, "my-repo");
    assert.equal(runs[0].branch, "feature/x");
    assert.equal(runs[0].slot, 1);
    assert.equal(runs[0].exclusiveRepo, true);
    assert.ok(runs[0].startedAt instanceof Date);
  });
});
