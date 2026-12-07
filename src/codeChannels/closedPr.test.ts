import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Octokit } from "@octokit/rest";
import type { Config } from "../config.js";
import { stub } from "../testStubs.js";
import { readClosedChannelPr, type ClosedPrDeps } from "./closedPr.js";
import type { CodeChannelEntry } from "./registry.js";

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type BranchPrs = Awaited<ReturnType<ClosedPrDeps["listBranchPrs"]>>;
type PullData = Awaited<ReturnType<Octokit["pulls"]["get"]>>["data"];

const ARCHIVED_AT = "2026-12-01T15:00:00.000Z";

let getOctokit: ReturnType<typeof vi.fn<ClosedPrDeps["getOctokit"]>>;
let listBranchPrs: ReturnType<typeof vi.fn<ClosedPrDeps["listBranchPrs"]>>;
let pullsGet: ReturnType<typeof vi.fn<Octokit["pulls"]["get"]>>;
let octokit: Octokit;
let deps: ClosedPrDeps;
let config: Config;

function entry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "my-repo",
    branch: "fix-login",
    channelId: "C1",
    frontSessionId: "s1",
    kickoffTs: "1.0",
    createdAt: "2026-11-01T00:00:00.000Z",
    archivedAt: ARCHIVED_AT,
    ...overrides,
  };
}

beforeEach(() => {
  pullsGet = vi.fn<Octokit["pulls"]["get"]>();
  octokit = stub<Octokit>({ pulls: { get: pullsGet } });
  getOctokit = vi.fn<ClosedPrDeps["getOctokit"]>().mockResolvedValue(octokit);
  listBranchPrs = vi.fn<ClosedPrDeps["listBranchPrs"]>();
  deps = { getOctokit, listBranchPrs };
  config = stub<Config>({
    repositories: [{ name: "my-repo", url: "https://github.com/acme/my-repo", description: "x" }],
  });
});

describe("readClosedChannelPr", () => {
  it("reads the recorded PR", async () => {
    pullsGet.mockResolvedValue(
      stub<Awaited<ReturnType<Octokit["pulls"]["get"]>>>({
        data: stub<PullData>({
          html_url: "https://github.com/acme/my-repo/pull/7",
          number: 7,
          title: "Fix login",
          state: "closed",
          merged: true,
          merged_at: "2026-11-30T10:00:00Z",
          closed_at: "2026-11-30T10:00:00Z",
        }),
      }),
    );

    const pr = await readClosedChannelPr(
      entry({ prUrl: "https://github.com/acme/my-repo/pull/7" }),
      config,
      deps,
    );

    expect(pr).toEqual({
      url: "https://github.com/acme/my-repo/pull/7",
      number: 7,
      title: "Fix login",
      state: "merged",
      mergedAt: "2026-11-30T10:00:00Z",
      closedAt: "2026-11-30T10:00:00Z",
    });
    expect(pullsGet).toHaveBeenCalledWith({ owner: "acme", repo: "my-repo", pull_number: 7 });
    expect(listBranchPrs).not.toHaveBeenCalled();
  });

  it("falls back to the branch's newest PR created before the archive", async () => {
    listBranchPrs.mockResolvedValue(
      stub<BranchPrs>([
        {
          html_url: "https://github.com/acme/my-repo/pull/3",
          number: 3,
          title: "Old",
          state: "closed",
          created_at: "2026-11-01T00:00:00Z",
          merged_at: null,
          closed_at: "2026-11-02T00:00:00Z",
        },
        {
          html_url: "https://github.com/acme/my-repo/pull/5",
          number: 5,
          title: "New",
          state: "closed",
          created_at: "2026-11-20T00:00:00Z",
          merged_at: "2026-11-21T00:00:00Z",
          closed_at: "2026-11-21T00:00:00Z",
        },
      ]),
    );

    const pr = await readClosedChannelPr(entry(), config, deps);

    expect(pr).toEqual({
      url: "https://github.com/acme/my-repo/pull/5",
      number: 5,
      title: "New",
      state: "merged",
      mergedAt: "2026-11-21T00:00:00Z",
      closedAt: "2026-11-21T00:00:00Z",
    });
    expect(listBranchPrs).toHaveBeenCalledWith(octokit, "acme", "my-repo", "fix-login", "all");
  });

  it("ignores a PR on a reused branch created after the archive", async () => {
    listBranchPrs.mockResolvedValue(
      stub<BranchPrs>([
        {
          html_url: "https://github.com/acme/my-repo/pull/9",
          number: 9,
          title: "Later",
          state: "open",
          created_at: "2026-12-05T00:00:00Z",
          merged_at: null,
          closed_at: null,
        },
        {
          html_url: "https://github.com/acme/my-repo/pull/4",
          number: 4,
          title: "Earlier",
          state: "closed",
          created_at: "2026-11-15T00:00:00Z",
          merged_at: null,
          closed_at: "2026-11-30T00:00:00Z",
        },
      ]),
    );

    const pr = await readClosedChannelPr(entry(), config, deps);

    expect(pr).toEqual({
      url: "https://github.com/acme/my-repo/pull/4",
      number: 4,
      title: "Earlier",
      state: "closed",
      mergedAt: null,
      closedAt: "2026-11-30T00:00:00Z",
    });
  });

  it("returns null when only a later PR exists", async () => {
    listBranchPrs.mockResolvedValue(
      stub<BranchPrs>([
        {
          html_url: "https://github.com/acme/my-repo/pull/9",
          number: 9,
          title: "Later",
          state: "open",
          created_at: "2026-12-05T00:00:00Z",
          merged_at: null,
          closed_at: null,
        },
      ]),
    );

    await expect(readClosedChannelPr(entry(), config, deps)).resolves.toBeNull();
  });

  it("returns unknown when a full page holds only later PRs", async () => {
    listBranchPrs.mockResolvedValue(
      stub<BranchPrs>(
        Array.from({ length: 100 }, (_, i) => ({
          html_url: `https://github.com/acme/my-repo/pull/${200 - i}`,
          number: 200 - i,
          title: "Later",
          state: "closed",
          created_at: "2026-12-05T00:00:00Z",
          merged_at: null,
          closed_at: "2026-12-06T00:00:00Z",
        })),
      ),
    );

    await expect(readClosedChannelPr(entry(), config, deps)).resolves.toBe("unknown");
  });

  it("returns null when the branch has no PR", async () => {
    listBranchPrs.mockResolvedValue([]);

    await expect(readClosedChannelPr(entry(), config, deps)).resolves.toBeNull();
  });

  it("returns unknown for an unconfigured repository", async () => {
    await expect(readClosedChannelPr(entry({ repo: "other" }), config, deps)).resolves.toBe(
      "unknown",
    );
    expect(getOctokit).not.toHaveBeenCalled();
  });

  it("returns unknown when reading the recorded PR fails", async () => {
    pullsGet.mockRejectedValue(new Error("boom"));

    await expect(
      readClosedChannelPr(entry({ prUrl: "https://github.com/acme/my-repo/pull/7" }), config, deps),
    ).resolves.toBe("unknown");
  });

  it("returns unknown when listing the branch's PRs fails", async () => {
    listBranchPrs.mockRejectedValue(new Error("boom"));

    await expect(readClosedChannelPr(entry(), config, deps)).resolves.toBe("unknown");
  });

  it("returns unknown for an unparseable recorded PR URL", async () => {
    await expect(readClosedChannelPr(entry({ prUrl: "not-a-url" }), config, deps)).resolves.toBe(
      "unknown",
    );
    expect(pullsGet).not.toHaveBeenCalled();
  });
});
