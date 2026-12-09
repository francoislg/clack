import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ArrayStoreHandle } from "../state/resilientStore.js";
import type { CodeChannelEntry, CodeChannelHelper } from "./registry.js";

const store = vi.hoisted(() => ({
  load: vi.fn<ArrayStoreHandle<CodeChannelEntry>["load"]>(),
  save: vi.fn<ArrayStoreHandle<CodeChannelEntry>["save"]>(),
  clearCache: vi.fn<ArrayStoreHandle<CodeChannelEntry>["clearCache"]>(),
  isFrozen: vi.fn<ArrayStoreHandle<CodeChannelEntry>["isFrozen"]>(),
}));

vi.mock("../state/resilientStore.js", () => ({
  createArrayStore: vi.fn(() => store),
}));

vi.mock("../config.js", () => ({
  getCodeChannelsPath: vi.fn(() => "/data/state/code-channels.json"),
}));

import {
  addCodeChannelHelper,
  claimCodeChannelArchive,
  codeChannelEntryZod,
  listArchivedCodeChannels,
  mergeCodeChannelPluginData,
  removeCodeChannelHelper,
  setCodeChannelAutoTest,
  findCodeChannelByChannel,
} from "./registry.js";

const base = {
  repo: "acme/web",
  branch: "fix/typo",
  channelId: "C1",
  frontSessionId: "s1",
  kickoffTs: "1.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("codeChannelEntryZod", () => {
  it("parses an entry without requesterId or isPrivate", () => {
    const parsed = codeChannelEntryZod.safeParse(base);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.requesterId).toBeUndefined();
    expect(parsed.data?.isPrivate).toBeUndefined();
  });

  it("keeps requesterId and isPrivate when present", () => {
    const parsed = codeChannelEntryZod.safeParse({
      ...base,
      requesterId: "U1",
      isPrivate: true,
    });

    expect(parsed.data).toMatchObject({ requesterId: "U1", isPrivate: true });
  });

  it("parses an entry without helpers", () => {
    const parsed = codeChannelEntryZod.safeParse(base);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.helpers).toBeUndefined();
  });

  it("parses an entry without pluginData", () => {
    const parsed = codeChannelEntryZod.safeParse(base);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.pluginData).toBeUndefined();
  });

  it("keeps pluginData when present", () => {
    const parsed = codeChannelEntryZod.safeParse({ ...base, pluginData: { idler: { x: 1 } } });

    expect(parsed.data?.pluginData).toEqual({ idler: { x: 1 } });
  });

  it("parses an entry without archivedOutcome", () => {
    const parsed = codeChannelEntryZod.safeParse(base);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.archivedOutcome).toBeUndefined();
  });

  it("keeps archivedOutcome when present", () => {
    const parsed = codeChannelEntryZod.safeParse({ ...base, archivedOutcome: "merged" });

    expect(parsed.data?.archivedOutcome).toBe("merged");
  });
});

describe("claimCodeChannelArchive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.save.mockResolvedValue(true);
  });

  it("records the archive time and the outcome", async () => {
    store.load.mockResolvedValue([{ ...base }]);

    await expect(claimCodeChannelArchive("C1", "discarded")).resolves.toBe(true);
    expect(store.save).toHaveBeenCalledWith([
      { ...base, archivedAt: expect.any(String), archivedOutcome: "discarded" },
    ]);
  });

  it("returns false and does not save for an already archived channel", async () => {
    store.load.mockResolvedValue([{ ...base, archivedAt: "2026-01-03T00:00:00.000Z" }]);

    await expect(claimCodeChannelArchive("C1", "discarded")).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });
});

describe("listArchivedCodeChannels", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns only the archived channels", async () => {
    const archived = {
      ...base,
      channelId: "C2",
      archivedAt: "2026-01-03T00:00:00.000Z",
      archivedOutcome: "merged",
    };
    store.load.mockResolvedValue([{ ...base }, archived]);

    await expect(listArchivedCodeChannels()).resolves.toEqual([archived]);
  });
});

describe("code channel helpers", () => {
  const helper: CodeChannelHelper = {
    userId: "U2",
    grantedBy: "U1",
    grantedAt: "2026-01-02T00:00:00.000Z",
  };
  let persisted: CodeChannelEntry[];

  beforeEach(() => {
    vi.clearAllMocks();
    persisted = [{ ...base }];
    store.load.mockImplementation(async () => persisted);
    store.save.mockImplementation(async (items) => {
      persisted = items;
      return true;
    });
  });

  it("adds then removes a helper", async () => {
    await expect(addCodeChannelHelper("C1", helper)).resolves.toBe(true);
    expect(persisted[0]?.helpers).toEqual([helper]);

    await expect(removeCodeChannelHelper("C1", "U2")).resolves.toBe(true);
    expect(persisted[0]?.helpers).toEqual([]);
    expect(store.save).toHaveBeenCalledTimes(2);
  });

  it("returns false and does not save when adding a duplicate helper", async () => {
    persisted = [{ ...base, helpers: [helper] }];

    await expect(addCodeChannelHelper("C1", { ...helper, grantedBy: "U3" })).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("returns false and does not save when adding to an archived channel", async () => {
    persisted = [{ ...base, archivedAt: "2026-01-03T00:00:00.000Z" }];

    await expect(addCodeChannelHelper("C1", helper)).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("returns false and does not save when removing from an archived channel", async () => {
    persisted = [{ ...base, archivedAt: "2026-01-03T00:00:00.000Z", helpers: [helper] }];

    await expect(removeCodeChannelHelper("C1", "U2")).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("returns false and does not save when removing a non-helper", async () => {
    persisted = [{ ...base, helpers: [helper] }];

    await expect(removeCodeChannelHelper("C1", "U9")).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });
});

describe("setCodeChannelAutoTest", () => {
  let persisted: CodeChannelEntry[];

  beforeEach(() => {
    vi.clearAllMocks();
    persisted = [{ ...base }];
    store.load.mockImplementation(async () => persisted);
    store.save.mockImplementation(async (items) => {
      persisted = items;
      return true;
    });
  });

  it("stores true then false on an open channel", async () => {
    await expect(setCodeChannelAutoTest("C1", true)).resolves.toBe(true);
    expect((await findCodeChannelByChannel("C1"))?.autoTest).toBe(true);

    await expect(setCodeChannelAutoTest("C1", false)).resolves.toBe(true);
    expect((await findCodeChannelByChannel("C1"))?.autoTest).toBe(false);
    expect(store.save).toHaveBeenCalledTimes(2);
  });

  it("returns false and does not save for an unknown channel", async () => {
    await expect(setCodeChannelAutoTest("C9", true)).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("returns false and does not save for an archived channel", async () => {
    persisted = [{ ...base, archivedAt: "2026-01-03T00:00:00.000Z" }];

    await expect(setCodeChannelAutoTest("C1", true)).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });
});

describe("mergeCodeChannelPluginData", () => {
  let persisted: CodeChannelEntry[];

  beforeEach(() => {
    vi.clearAllMocks();
    persisted = [{ ...base }];
    store.load.mockImplementation(async () => persisted);
    store.save.mockImplementation(async (items) => {
      persisted = items;
      return true;
    });
  });

  it("merges into a plugin's data, keeping earlier keys and overriding given ones", async () => {
    await expect(mergeCodeChannelPluginData("C1", "idler", { a: 1, b: 2 })).resolves.toBe(true);
    expect(persisted[0]?.pluginData).toEqual({ idler: { a: 1, b: 2 } });

    await expect(mergeCodeChannelPluginData("C1", "idler", { b: 3, c: 4 })).resolves.toBe(true);
    expect(persisted[0]?.pluginData).toEqual({ idler: { a: 1, b: 3, c: 4 } });
  });

  it("keeps each plugin's data separate", async () => {
    await mergeCodeChannelPluginData("C1", "idler", { a: 1 });
    await mergeCodeChannelPluginData("C1", "other", { z: true });

    expect(persisted[0]?.pluginData).toEqual({ idler: { a: 1 }, other: { z: true } });
  });

  it("replaces a prior slice that is not an object instead of spreading it", async () => {
    persisted = [{ ...base, pluginData: { idler: "corrupt" } }];

    await expect(mergeCodeChannelPluginData("C1", "idler", { a: 1 })).resolves.toBe(true);
    expect(persisted[0]?.pluginData).toEqual({ idler: { a: 1 } });
  });

  it("returns false and does not save for an archived channel", async () => {
    persisted = [{ ...base, archivedAt: "2026-01-03T00:00:00.000Z" }];

    await expect(mergeCodeChannelPluginData("C1", "idler", { a: 1 })).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("returns false and does not save for an unknown channel", async () => {
    await expect(mergeCodeChannelPluginData("C9", "idler", { a: 1 })).resolves.toBe(false);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("keeps both a plugin-data merge and a helper add issued together", async () => {
    const helper: CodeChannelHelper = {
      userId: "U2",
      grantedBy: "U1",
      grantedAt: "2026-01-02T00:00:00.000Z",
    };

    await expect(
      Promise.all([
        mergeCodeChannelPluginData("C1", "idler", { a: 1 }),
        addCodeChannelHelper("C1", helper),
      ]),
    ).resolves.toEqual([true, true]);
    expect(persisted[0]).toMatchObject({ pluginData: { idler: { a: 1 } }, helpers: [helper] });
  });
});
