import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  setupMemoryId,
  loadSetupNotes,
  setupEntryWasRewritten,
  setupNotesLogLine,
  buildSetupMemoryPromptSections,
} from "./setupMemory.js";
import { getMemory, type MemoryEntry } from "../memoryRegistry.js";

vi.mock("../memoryRegistry.js", () => ({
  getMemory: vi.fn(),
}));

const getMemoryMock = vi.mocked(getMemory);

function makeEntry(what: string): MemoryEntry {
  return {
    id: "worker-setup:acme",
    what,
    why: "learned during a worker run",
    references: [],
    linkedMemories: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
}

describe("setupMemoryId", () => {
  it("builds the worker and tester keyed ids", () => {
    expect(setupMemoryId("worker", "acme")).toBe("worker-setup:acme");
    expect(setupMemoryId("tester", "acme")).toBe("tester-setup:acme");
  });
});

describe("loadSetupNotes", () => {
  beforeEach(() => {
    getMemoryMock.mockReset();
  });

  it("returns the entry's what text and updatedAt when present", async () => {
    getMemoryMock.mockResolvedValue(makeEntry("## Services\n- web: pnpm dev, port 3000"));
    const loaded = await loadSetupNotes("worker", "acme");
    expect(loaded).toEqual({
      notes: "## Services\n- web: pnpm dev, port 3000",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(getMemoryMock).toHaveBeenCalledWith("worker-setup:acme");
  });

  it("looks up the tester key for tester runs", async () => {
    getMemoryMock.mockResolvedValue(null);
    await loadSetupNotes("tester", "acme");
    expect(getMemoryMock).toHaveBeenCalledWith("tester-setup:acme");
  });

  it("returns null when no entry exists", async () => {
    getMemoryMock.mockResolvedValue(null);
    expect(await loadSetupNotes("worker", "acme")).toBeNull();
  });

  it("returns null for a whitespace-only what", async () => {
    getMemoryMock.mockResolvedValue(makeEntry("   \n  "));
    expect(await loadSetupNotes("worker", "acme")).toBeNull();
  });

  it("returns null when the store lookup throws", async () => {
    getMemoryMock.mockRejectedValue(new Error("store corrupted"));
    expect(await loadSetupNotes("tester", "acme")).toBeNull();
  });
});

describe("setupEntryWasRewritten", () => {
  beforeEach(() => {
    getMemoryMock.mockReset();
  });

  it("reports rewritten when updatedAt changed from the baseline", async () => {
    getMemoryMock.mockResolvedValue(makeEntry("## Services"));
    const rewritten = await setupEntryWasRewritten("tester", "acme", "2026-01-01T12:00:00.000Z");
    expect(rewritten).toBe(true);
    expect(getMemoryMock).toHaveBeenCalledWith("tester-setup:acme");
  });

  it("reports untouched when updatedAt equals the baseline", async () => {
    getMemoryMock.mockResolvedValue(makeEntry("## Services"));
    const rewritten = await setupEntryWasRewritten("tester", "acme", "2026-01-02T00:00:00.000Z");
    expect(rewritten).toBe(false);
  });

  it("reports rewritten when an entry appeared where the baseline was null", async () => {
    getMemoryMock.mockResolvedValue(makeEntry("## Services"));
    expect(await setupEntryWasRewritten("tester", "acme", null)).toBe(true);
  });

  it("fails open (not rewritten) on a missing entry", async () => {
    getMemoryMock.mockResolvedValue(null);
    expect(await setupEntryWasRewritten("tester", "acme", null)).toBe(false);
  });

  it("fails open (not rewritten) when the store lookup throws", async () => {
    getMemoryMock.mockRejectedValue(new Error("store corrupted"));
    expect(await setupEntryWasRewritten("tester", "acme", "2026-01-01T00:00:00.000Z")).toBe(false);
  });
});

describe("setupNotesLogLine", () => {
  it("reports length and staleness timestamp when notes were loaded", () => {
    const line = setupNotesLogLine({
      notes: "## Services\n- web",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(line).toBe("Setup notes: injected (17 chars, updated 2026-01-02T00:00:00.000Z)");
  });

  it("reports a cold run when there are no notes", () => {
    expect(setupNotesLogLine(null)).toBe("Setup notes: none (cold run)");
  });
});

describe("buildSetupMemoryPromptSections", () => {
  it("places the recipe in what per the directive, warning off why/nextSteps", () => {
    const sections = buildSetupMemoryPromptSections("tester", "acme", null);
    expect(sections).toContain("REPO SETUP MEMORY");
    expect(sections).toContain("the full body goes in `what`");
    expect(sections).toContain("never in `why` or `nextSteps`");
  });

  it("asks for changed sections only, with the full recipe reserved for first writes", () => {
    const sections = buildSetupMemoryPromptSections("tester", "acme", null);
    expect(sections).toContain("`sections`");
    expect(sections).toContain("`removeSections`");
    expect(sections).toContain("only the sections that changed");
    expect(sections).toContain("COMPLETE current section");
    expect(sections).toContain("Only when no entry exists yet");
    expect(sections).toContain("Never append deltas");
    expect(sections).toContain("## Services");
    expect(sections).toContain("## Prerequisites");
    expect(sections).toContain("## Doc sources");
    expect(sections).toContain("## Quirks");
    expect(sections).toContain("Do not set staleAfter");
  });

  it("prefixes the notes section when notes exist", () => {
    const sections = buildSetupMemoryPromptSections("worker", "acme", "## Services\n- web");
    expect(sections).toContain("NOTES FROM PREVIOUS RUNS");
    expect(sections).toContain("## Services\n- web");
  });
});
