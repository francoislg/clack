import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { codeChannelView, readEntryFreshness } from "./view.js";
import type { CodeChannelEntry } from "./registry.js";
import type { readBranchFreshness } from "./freshness.js";
import type { Config, RepositoryConfig } from "../config.js";
import { stub } from "../testStubs.js";

const REPO: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/acme/my-repo",
  description: "A repo",
  branch: "main",
};

const OTHER_REPO: RepositoryConfig = {
  name: "other-repo",
  url: "https://github.com/acme/other-repo",
  description: "Another repo",
};

const BASE_ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const FULL_ENTRY: CodeChannelEntry = {
  ...BASE_ENTRY,
  prUrl: "https://github.com/acme/my-repo/pull/7",
  requesterId: "U_OWNER",
  isPrivate: false,
  helpers: [
    { userId: "U_HELPER_1", grantedBy: "U_OWNER", grantedAt: "2026-01-02T00:00:00.000Z" },
    { userId: "U_HELPER_2", grantedBy: "U_HELPER_1", grantedAt: "2026-01-03T00:00:00.000Z" },
  ],
};

describe("codeChannelView", () => {
  it("builds the full view of an entry, without freshness when none is given", () => {
    const view = codeChannelView(FULL_ENTRY, "running");

    expect(view).toEqual({
      repo: "my-repo",
      branch: "clack/fix/x",
      channelId: "C_CODE",
      prUrl: "https://github.com/acme/my-repo/pull/7",
      isPrivate: false,
      state: "running",
      owner: "U_OWNER",
      helpers: [
        { userId: "U_HELPER_1", addedBy: "U_OWNER" },
        { userId: "U_HELPER_2", addedBy: "U_HELPER_1" },
      ],
    });
    expect(view).not.toHaveProperty("freshness");
  });

  it("reports an unknown owner, no prUrl key and empty helpers when the entry lacks them", () => {
    const view = codeChannelView(BASE_ENTRY, "idle");

    expect(view.owner).toBe("unknown");
    expect(view).not.toHaveProperty("prUrl");
    expect(view.helpers).toEqual([]);
  });

  it.each([
    ["undefined", undefined],
    ["true", true],
  ] as const)("is private when isPrivate is %s", (_label, isPrivate) => {
    expect(codeChannelView({ ...BASE_ENTRY, isPrivate }, "idle").isPrivate).toBe(true);
  });

  it.each([
    ["an object", { behindBy: 3, aheadBy: 2, hasConflicts: false }],
    ["unknown", "unknown"],
  ] as const)("includes freshness when given as %s", (_label, freshness) => {
    expect(codeChannelView(BASE_ENTRY, "idle", freshness).freshness).toEqual(freshness);
  });
});

describe("readEntryFreshness", () => {
  let read: Mock<typeof readBranchFreshness>;

  beforeEach(() => {
    read = vi.fn<typeof readBranchFreshness>();
  });

  it("reads the freshness of a configured repository's branch", async () => {
    const freshness = { behindBy: 1, aheadBy: 4, hasConflicts: true };
    read.mockResolvedValue(freshness);
    const config = stub<Config>({ repositories: [OTHER_REPO, REPO] });

    const result = await readEntryFreshness(FULL_ENTRY, config, read);

    expect(read).toHaveBeenCalledWith(REPO, "clack/fix/x", FULL_ENTRY.prUrl);
    expect(result).toBe(freshness);
  });

  it("reports unknown without reading when the repository is not configured", async () => {
    const config = stub<Config>({ repositories: [OTHER_REPO] });

    const result = await readEntryFreshness(FULL_ENTRY, config, read);

    expect(result).toBe("unknown");
    expect(read).not.toHaveBeenCalled();
  });
});
