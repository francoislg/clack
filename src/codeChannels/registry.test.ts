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

import { addCodeChannelHelper, codeChannelEntryZod, removeCodeChannelHelper } from "./registry.js";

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
