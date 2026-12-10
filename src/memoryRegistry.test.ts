import { resolve } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { applySectionUpdates } from "./memory/markdownSections.js";
import {
  setMemoryRegistryDeps,
  resetMemoryRegistryDeps,
  clearMemoryCache,
  clearBeforeExpireHooks,
  registerBeforeExpire,
  loadMemoryStore,
  getMemory,
  rememberCore,
  mergeMemoryNamespace,
  getMemoryNamespace,
  forgetMemory,
  pruneExpired,
  searchMemory,
  archive,
  MemoryEntryNotFoundError,
} from "./memoryRegistry.js";
import { inMemoryDeps } from "./memoryRegistry.testHelpers.js";

vi.mock("./memory/markdownSections.js", () => ({ applySectionUpdates: vi.fn() }));

let fixedNow = new Date("2026-06-16T12:00:00.000Z");

beforeEach(() => {
  clearMemoryCache();
  clearBeforeExpireHooks();
  const { deps } = inMemoryDeps(() => fixedNow);
  setMemoryRegistryDeps(deps);
});

afterEach(() => {
  resetMemoryRegistryDeps();
  clearMemoryCache();
  clearBeforeExpireHooks();
});

describe("memoryRegistry persistence", () => {
  it("returns the empty store when no file exists", async () => {
    expect(await loadMemoryStore()).toEqual({});
  });

  it("returns the empty store on malformed JSON rather than throwing", async () => {
    const { deps, files } = inMemoryDeps(() => fixedNow);
    files.set(resolve(process.cwd(), "data", "state", "memory.json"), "{ not json");
    clearMemoryCache();
    setMemoryRegistryDeps(deps);
    expect(await loadMemoryStore()).toEqual({});
  });

  it("remembers a core entry and reads it back, stamping timestamps", async () => {
    const { entry, previous } = await rememberCore({
      id: "note:a",
      what: "remember a",
      why: "because",
    });
    expect(entry.createdAt).toBe(fixedNow.toISOString());
    expect(entry.updatedAt).toBe(fixedNow.toISOString());
    expect(previous).toBeUndefined();
    const got = await getMemory("note:a");
    expect(got?.what).toBe("remember a");
  });

  it("returns the replaced entry on overwrite", async () => {
    await rememberCore({ id: "x", what: "the original full body" });
    const { entry, previous } = await rememberCore({ id: "x", what: "v2" });
    expect(entry.what).toBe("v2");
    expect(previous?.what).toBe("the original full body");
  });

  it("preserves createdAt and plugin namespaces across a core update", async () => {
    await rememberCore({ id: "x", what: "v1" });
    await mergeMemoryNamespace("idler", "x", { priority: 5 });
    const created = (await getMemory("x"))?.createdAt;

    fixedNow = new Date("2026-06-17T12:00:00.000Z");
    await rememberCore({ id: "x", what: "v2" });
    const entry = await getMemory("x");
    expect(entry?.what).toBe("v2");
    expect(entry?.createdAt).toBe(created);
    expect(entry?.plugins?.idler).toEqual({ priority: 5 });
  });
});

describe("memoryRegistry namespace", () => {
  it("rejects a merge for an unknown id (core-first)", async () => {
    await expect(mergeMemoryNamespace("idler", "missing", { a: 1 })).rejects.toBeInstanceOf(
      MemoryEntryNotFoundError,
    );
  });

  it("field-merges the namespace slice", async () => {
    await rememberCore({ id: "x" });
    await mergeMemoryNamespace("idler", "x", { priority: 1, open: true });
    await mergeMemoryNamespace("idler", "x", { priority: 2 });
    expect(await getMemoryNamespace("idler", "x")).toEqual({ priority: 2, open: true });
  });

  it("serializes concurrent merges without losing updates", async () => {
    await rememberCore({ id: "x" });
    await Promise.all([
      mergeMemoryNamespace("idler", "x", { a: 1 }),
      mergeMemoryNamespace("trivia", "x", { b: 2 }),
    ]);
    const entry = await getMemory("x");
    expect(entry?.plugins?.idler).toEqual({ a: 1 });
    expect(entry?.plugins?.trivia).toEqual({ b: 2 });
  });

  it("bumps updatedAt by default but preserves it with touch:false", async () => {
    const original = fixedNow;
    try {
      await rememberCore({ id: "x", what: "v1" });
      const created = (await getMemory("x"))?.createdAt;

      fixedNow = new Date("2026-06-16T13:00:00.000Z");
      await mergeMemoryNamespace("idler", "x", { priority: 1 });
      expect((await getMemory("x"))?.updatedAt).toBe(fixedNow.toISOString());

      fixedNow = new Date("2026-06-16T14:00:00.000Z");
      await mergeMemoryNamespace("idler", "x", { ignoredAt: "snap" }, { touch: false });
      const after = await getMemory("x");
      expect(after?.updatedAt).toBe("2026-06-16T13:00:00.000Z");
      expect(after?.plugins?.idler).toEqual({ priority: 1, ignoredAt: "snap" });
      expect(after?.createdAt).toBe(created);
    } finally {
      fixedNow = original;
    }
  });
});

describe("memoryRegistry search", () => {
  beforeEach(async () => {
    fixedNow = new Date("2026-06-16T12:00:00.000Z");
    await rememberCore({ id: "note:login", what: "login crash on prod" });
    fixedNow = new Date("2026-06-16T13:00:00.000Z");
    await rememberCore({ id: "note:export", what: "export job slow" });
  });

  it("matches a keyword over core text and returns whole entries", async () => {
    const result = await searchMemory({ query: "login" });
    expect(result.total).toBe(1);
    expect(result.entries[0].id).toBe("note:login");
  });

  it("paginates and reports the full total", async () => {
    const result = await searchMemory({ limit: 1, offset: 0 });
    expect(result.total).toBe(2);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].id).toBe("note:export"); // newest updatedAt first
  });

  it("filters by updatedAt range", async () => {
    const result = await searchMemory({ from: "2026-06-16T12:30:00.000Z" });
    expect(result.total).toBe(1);
    expect(result.entries[0].id).toBe("note:export");
  });
});

describe("memoryRegistry linkedMemories", () => {
  it("passes links through and reads them back", async () => {
    await rememberCore({
      id: "note:a",
      linkedMemories: [{ id: "sentry:1", reason: "root cause of" }],
    });
    const entry = await getMemory("note:a");
    expect(entry?.linkedMemories).toEqual([{ id: "sentry:1", reason: "root cause of" }]);
  });

  it("keeps existing links when a later update omits the field (omit-to-keep)", async () => {
    await rememberCore({ id: "x", linkedMemories: [{ id: "y", reason: "blocks" }] });
    await rememberCore({ id: "x", what: "updated" });
    const entry = await getMemory("x");
    expect(entry?.what).toBe("updated");
    expect(entry?.linkedMemories).toEqual([{ id: "y", reason: "blocks" }]);
  });

  it("preserves references and plugin namespaces across a link-only update", async () => {
    await rememberCore({
      id: "x",
      references: [{ kind: "github-pr", id: "1", howToRead: "r", howToComment: "c" }],
    });
    await mergeMemoryNamespace("idler", "x", { priority: 7 });
    await rememberCore({ id: "x", linkedMemories: [{ id: "z", reason: "duplicate of" }] });
    const entry = await getMemory("x");
    expect(entry?.references).toHaveLength(1);
    expect(entry?.plugins?.idler).toEqual({ priority: 7 });
    expect(entry?.linkedMemories).toEqual([{ id: "z", reason: "duplicate of" }]);
  });

  it("accepts a link to an id that does not exist (dangling-tolerant)", async () => {
    const { entry } = await rememberCore({
      id: "x",
      linkedMemories: [{ id: "note:absent", reason: "supersedes" }],
    });
    expect(entry.linkedMemories).toEqual([{ id: "note:absent", reason: "supersedes" }]);
  });

  it("reads a legacy record (no linkedMemories field) back as an empty array, otherwise unchanged", async () => {
    const { deps, files } = inMemoryDeps(() => fixedNow);
    files.set(
      resolve(process.cwd(), "data", "state", "memory.json"),
      JSON.stringify({
        "note:legacy": {
          id: "note:legacy",
          what: "old",
          why: "still here",
          references: [],
          createdAt: "t0",
          updatedAt: "t1",
        },
      }),
    );
    clearMemoryCache();
    setMemoryRegistryDeps(deps);
    const entry = await getMemory("note:legacy");
    expect(entry?.linkedMemories).toEqual([]);
    expect(entry?.what).toBe("old");
    expect(entry?.why).toBe("still here");
  });

  it("preserves links when a plugin merges its namespace", async () => {
    await rememberCore({ id: "x", linkedMemories: [{ id: "y", reason: "blocks" }] });
    await mergeMemoryNamespace("idler", "x", { priority: 3 });
    const entry = await getMemory("x");
    expect(entry?.linkedMemories).toEqual([{ id: "y", reason: "blocks" }]);
    expect(entry?.plugins?.idler).toEqual({ priority: 3 });
  });

  it("forgets an entry that carries links cleanly", async () => {
    await rememberCore({ id: "x", linkedMemories: [{ id: "y", reason: "supersedes" }] });
    const { deleted } = await forgetMemory("x");
    expect(deleted).toBe(true);
    expect(await getMemory("x")).toBeNull();
  });

  it("archives an entry that carries links, removing it from the active store", async () => {
    await rememberCore({ id: "x", what: "done", linkedMemories: [{ id: "y", reason: "tracks" }] });
    const { archived } = await archive("x", { summary: "x", outcome: "shipped" });
    expect(archived).toBe(true);
    expect(await getMemory("x")).toBeNull();
  });
});

describe("memoryRegistry search — link enrichment", () => {
  it("matches a keyword found only in a link's reason", async () => {
    await rememberCore({
      id: "note:a",
      what: "unrelated text",
      linkedMemories: [{ id: "b", reason: "performance regression follow-up" }],
    });
    const result = await searchMemory({ query: "regression" });
    expect(result.total).toBe(1);
    expect(result.entries[0].id).toBe("note:a");
  });

  it("does not make a link's target id searchable on the linking entry", async () => {
    await rememberCore({ id: "note:a", linkedMemories: [{ id: "secret-target", reason: "x" }] });
    // The link id is not in the haystack, so searching it surfaces nothing — one entry never
    // leaks into a search for another's id.
    const result = await searchMemory({ query: "secret-target" });
    expect(result.total).toBe(0);
  });

  it("annotates a link to an archived target with the archived summary/outcome", async () => {
    await rememberCore({ id: "sentry:1", what: "login crash" });
    await archive("sentry:1", { summary: "login crash", outcome: "fixed in #123" });
    await rememberCore({ id: "note:a", linkedMemories: [{ id: "sentry:1", reason: "tracked" }] });

    const result = await searchMemory({ query: "tracked" });
    expect(result.entries[0].linkedMemories[0]).toEqual({
      id: "sentry:1",
      reason: "tracked",
      archived: { summary: "login crash", outcome: "fixed in #123" },
    });
  });

  it("leaves active and truly-unknown links unannotated", async () => {
    await rememberCore({ id: "active-target", what: "still here" });
    await rememberCore({
      id: "note:a",
      linkedMemories: [
        { id: "active-target", reason: "relates to" },
        { id: "ghost", reason: "vanished" },
      ],
    });
    const result = await searchMemory({ query: "relates" });
    expect(result.entries[0].linkedMemories).toEqual([
      { id: "active-target", reason: "relates to" },
      { id: "ghost", reason: "vanished" },
    ]);
  });

  it("does not persist the archive annotation back onto the stored entry", async () => {
    await rememberCore({ id: "sentry:1", what: "crash" });
    await archive("sentry:1", { summary: "crash", outcome: "done" });
    await rememberCore({ id: "note:a", linkedMemories: [{ id: "sentry:1", reason: "tracked" }] });

    await searchMemory({ query: "tracked" });
    const stored = await getMemory("note:a");
    expect(stored?.linkedMemories).toEqual([{ id: "sentry:1", reason: "tracked" }]);
  });
});

describe("memoryRegistry expiry", () => {
  it("prunes an entry past its staleAfter.date", async () => {
    await rememberCore({ id: "old", staleAfter: { date: "2020-01-01T00:00:00.000Z" } });
    await rememberCore({ id: "fresh", staleAfter: { date: "2099-01-01T00:00:00.000Z" } });
    const deleted = await pruneExpired(fixedNow);
    expect(deleted).toEqual(["old"]);
    expect(await getMemory("old")).toBeNull();
    expect(await getMemory("fresh")).not.toBeNull();
  });

  it("never prunes an entry without a staleAfter.date", async () => {
    await rememberCore({ id: "permanent", staleAfter: { reason: "until X ships" } });
    expect(await pruneExpired(fixedNow)).toEqual([]);
    expect(await getMemory("permanent")).not.toBeNull();
  });

  it("consults the pre-expire hook only for entries carrying that plugin's slice", async () => {
    await rememberCore({ id: "with-slot", staleAfter: { date: "2020-01-01T00:00:00.000Z" } });
    await mergeMemoryNamespace("idler", "with-slot", { open: true });
    registerBeforeExpire("idler", () => ({ vetoed: true }));

    const deleted = await pruneExpired(fixedNow);
    expect(deleted).toEqual([]);
    expect(await getMemory("with-slot")).not.toBeNull();
  });

  it("treats a throwing hook as a veto (fail-safe)", async () => {
    await rememberCore({ id: "boom", staleAfter: { date: "2020-01-01T00:00:00.000Z" } });
    await mergeMemoryNamespace("idler", "boom", { open: true });
    registerBeforeExpire("idler", () => {
      throw new Error("hook bug");
    });
    const { deleted } = await forgetMemory("boom");
    expect(deleted).toBe(false);
    expect(await getMemory("boom")).not.toBeNull();
  });

  it("applies extendUntil from a hook and retains the entry", async () => {
    await rememberCore({ id: "extend", staleAfter: { date: "2020-01-01T00:00:00.000Z" } });
    await mergeMemoryNamespace("idler", "extend", { open: true });
    registerBeforeExpire("idler", () => ({
      vetoed: true,
      extendUntil: "2030-01-01T00:00:00.000Z",
    }));
    await forgetMemory("extend");
    const entry = await getMemory("extend");
    expect(entry?.staleAfter?.date).toBe("2030-01-01T00:00:00.000Z");
  });
});

describe("memoryRegistry section updates", () => {
  beforeEach(() => {
    vi.mocked(applySectionUpdates).mockReset();
  });

  it("merges sections against the stored what and keeps the other fields", async () => {
    await rememberCore({ id: "x", what: "stored body", why: "w", nextSteps: "n" });
    const actions = [{ name: "Quirks", action: "replaced" as const }];
    vi.mocked(applySectionUpdates).mockReturnValue({
      what: "merged body",
      actions,
      missing: ["Legacy"],
    });

    const result = await rememberCore({
      id: "x",
      sections: [{ name: "Quirks", body: "b" }],
      removeSections: ["Legacy"],
    });

    expect(applySectionUpdates).toHaveBeenCalledTimes(1);
    expect(applySectionUpdates).toHaveBeenCalledWith("stored body", {
      sections: [{ name: "Quirks", body: "b" }],
      removeSections: ["Legacy"],
    });
    expect(result.entry.what).toBe("merged body");
    const stored = await getMemory("x");
    expect(stored?.what).toBe("merged body");
    expect(stored?.why).toBe("w");
    expect(stored?.nextSteps).toBe("n");
    expect(result.sectionUpdate).toEqual({ actions, missing: ["Legacy"] });
  });

  it("merges against an empty what when the entry does not exist", async () => {
    vi.mocked(applySectionUpdates).mockReturnValue({ what: "merged", actions: [], missing: [] });

    await rememberCore({ id: "x", sections: [{ name: "Q", body: "b" }] });

    expect(applySectionUpdates).toHaveBeenCalledWith("", {
      sections: [{ name: "Q", body: "b" }],
      removeSections: undefined,
    });
  });

  it("rejects what combined with sections before any write", async () => {
    await expect(
      rememberCore({ id: "x", what: "a", sections: [{ name: "Q", body: "b" }] }),
    ).rejects.toThrow(/cannot be combined/);
    expect(applySectionUpdates).not.toHaveBeenCalled();
    expect(await getMemory("x")).toBeNull();
  });

  it("rejects what combined with removeSections before any write", async () => {
    await expect(rememberCore({ id: "x", what: "a", removeSections: [] })).rejects.toThrow(
      /cannot be combined/,
    );
    expect(applySectionUpdates).not.toHaveBeenCalled();
    expect(await getMemory("x")).toBeNull();
  });

  it("returns no sectionUpdate for a plain what write", async () => {
    const result = await rememberCore({ id: "x", what: "plain" });
    expect(result).not.toHaveProperty("sectionUpdate");
    expect(applySectionUpdates).not.toHaveBeenCalled();
  });
});
