import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const paths = vi.hoisted(() => ({ file: "" }));

vi.mock("../config.js", () => ({
  getCodeChannelsPath: vi.fn(() => paths.file),
}));

import {
  _resetCodeChannelIndexForTesting,
  countArchivedCodeChannels,
  findCodeChannelByChannel,
  findOpenCodeChannel,
  initCodeChannelIndex,
  isCodeChannel,
  claimCodeChannelArchive,
  listOpenCodeChannels,
  recordCodeChannel,
  updateCodeChannel,
  type CodeChannelEntry,
} from "./registry.js";

function entry(channelId: string, overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "web",
    branch: "feat/x",
    channelId,
    frontSessionId: "sess-1",
    kickoffTs: "1700000000.000100",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("code channel registry", () => {
  let tempDir: string;

  async function seed(channels: object[]): Promise<void> {
    await writeFile(paths.file, JSON.stringify({ channels }));
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "code-channels-"));
    await mkdir(join(tempDir, "state"), { recursive: true });
    paths.file = join(tempDir, "state", "code-channels.json");
    _resetCodeChannelIndexForTesting();
  });

  afterEach(async () => {
    _resetCodeChannelIndexForTesting();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("finds a recorded channel by repo+branch and by channel id", async () => {
    const recorded = entry("C1", { originChannelId: "C0", originTs: "1.2" });
    await recordCodeChannel(recorded);

    await expect(findOpenCodeChannel("web", "feat/x")).resolves.toEqual(recorded);
    await expect(findCodeChannelByChannel("C1")).resolves.toEqual(recorded);
    await expect(findOpenCodeChannel("web", "other")).resolves.toBeNull();

    _resetCodeChannelIndexForTesting();
    await expect(findCodeChannelByChannel("C1")).resolves.toEqual(recorded);
  });

  it("ignores archived entries when finding the open one and counts them", async () => {
    await seed([
      entry("C1", { archivedAt: "2026-01-02T00:00:00.000Z" }),
      entry("C2", { archivedAt: "2026-01-03T00:00:00.000Z" }),
      entry("C3"),
      entry("C4", { branch: "feat/y", archivedAt: "2026-01-03T00:00:00.000Z" }),
    ]);

    await expect(findOpenCodeChannel("web", "feat/x")).resolves.toEqual(entry("C3"));
    await expect(countArchivedCodeChannels("web", "feat/x")).resolves.toBe(2);
    await expect(findCodeChannelByChannel("C1")).resolves.toEqual(
      entry("C1", { archivedAt: "2026-01-02T00:00:00.000Z" }),
    );
  });

  it("lists only the open channels", async () => {
    await seed([
      entry("C1", { archivedAt: "2026-01-02T00:00:00.000Z" }),
      entry("C2"),
      entry("C3", { branch: "feat/y" }),
    ]);

    await expect(listOpenCodeChannels()).resolves.toEqual([
      entry("C2"),
      entry("C3", { branch: "feat/y" }),
    ]);
  });

  it("returns null when only archived entries match", async () => {
    await seed([entry("C1", { archivedAt: "2026-01-02T00:00:00.000Z" })]);
    await expect(findOpenCodeChannel("web", "feat/x")).resolves.toBeNull();
  });

  it("quarantines a malformed entry and still loads the valid ones", async () => {
    await seed([entry("C1"), { repo: "web", channelId: 42 }, entry("C2", { branch: "feat/y" })]);

    await expect(findCodeChannelByChannel("C1")).resolves.toEqual(entry("C1"));
    await expect(findCodeChannelByChannel("C2")).resolves.toEqual(
      entry("C2", { branch: "feat/y" }),
    );

    const raw = await readFile(paths.file, "utf-8");
    expect(JSON.parse(raw)).toMatchObject({
      channels: [entry("C1"), entry("C2", { branch: "feat/y" })],
    });
    expect(raw).toContain('"channelId": 42');
  });

  it("tracks open channels in the index and rebuilds it from disk", async () => {
    expect(isCodeChannel("C1")).toBe(false);
    await recordCodeChannel(entry("C1"));
    await recordCodeChannel(entry("C2", { branch: "feat/y" }));
    expect(isCodeChannel("C1")).toBe(true);

    await expect(claimCodeChannelArchive("C1", "merged")).resolves.toBe(true);
    await expect(findCodeChannelByChannel("C1")).resolves.toMatchObject({
      archivedOutcome: "merged",
      archivedAt: expect.any(String),
    });
    expect(isCodeChannel("C1")).toBe(false);
    expect(isCodeChannel("C2")).toBe(true);

    _resetCodeChannelIndexForTesting();
    expect(isCodeChannel("C2")).toBe(false);

    await initCodeChannelIndex();
    expect(isCodeChannel("C1")).toBe(false);
    expect(isCodeChannel("C2")).toBe(true);
  });

  it("lets exactly one of two concurrent archive claims win", async () => {
    await recordCodeChannel(entry("C1"));

    const claims = await Promise.all([
      claimCodeChannelArchive("C1", "merged"),
      claimCodeChannelArchive("C1", "merged"),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);
    _resetCodeChannelIndexForTesting();
    await expect(findCodeChannelByChannel("C1")).resolves.toMatchObject({
      archivedAt: expect.any(String),
    });
    await expect(claimCodeChannelArchive("C1", "merged")).resolves.toBe(false);
  });

  it("does not claim an unknown channel", async () => {
    await expect(claimCodeChannelArchive("C_MISSING", "merged")).resolves.toBe(false);
  });

  it("persists diffHash and prUrl updates", async () => {
    await recordCodeChannel(entry("C1"));
    await updateCodeChannel("C1", {
      diffHash: "abc",
      prUrl: "https://example.com/pr/1",
      planCanvasId: "F_PLAN",
    });

    _resetCodeChannelIndexForTesting();
    await expect(findCodeChannelByChannel("C1")).resolves.toEqual(
      entry("C1", { diffHash: "abc", prUrl: "https://example.com/pr/1", planCanvasId: "F_PLAN" }),
    );
  });
});
