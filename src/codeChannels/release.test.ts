import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveChangeState } from "../changes/activeState.js";
import type { RepositoryConfig } from "../config.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getGitInstance } from "../repositories.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { hasUnpushedCommits } from "../workers/quarantine.js";
import type { Worker } from "../workers/types.js";
import type { CodeChannelEntry } from "./registry.js";
import { hasUnpushedWork, releaseWorkSession, type ReleaseDeps } from "./release.js";

vi.mock("../repositories.js", () => ({ getGitInstance: vi.fn() }));
vi.mock("../workers/quarantine.js", () => ({
  getDirtyTrackedFiles: vi.fn(),
  hasUnpushedCommits: vi.fn(),
}));

type GitInstance = ReturnType<typeof getGitInstance>;

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const WORKER = stub<Worker>({ id: "w1", repo: "my-repo", worktreePath: "/wt/w1" });

describe("releaseWorkSession", () => {
  let client: MockSlackClient;
  let deps: {
    [K in keyof ReleaseDeps]: ReturnType<typeof vi.fn<ReleaseDeps[K]>>;
  };

  beforeEach(() => {
    client = createSlackClientMock();
    client.chat.postMessage.mockResolvedValue({ ok: true });
    deps = {
      isRecording: vi.fn<ReleaseDeps["isRecording"]>().mockReturnValue(false),
      claimChannelLaunch: vi.fn<ReleaseDeps["claimChannelLaunch"]>().mockReturnValue(true),
      releaseChannelLaunch: vi.fn<ReleaseDeps["releaseChannelLaunch"]>(),
      resolveChannelChange: vi
        .fn<ReleaseDeps["resolveChannelChange"]>()
        .mockResolvedValue({ change: stub<ActiveChangeState>({ status: "pr_created" }) }),
      findWorkerByBranch: vi.fn<ReleaseDeps["findWorkerByBranch"]>().mockReturnValue(WORKER),
      getDirtyTrackedFiles: vi.fn<ReleaseDeps["getDirtyTrackedFiles"]>().mockResolvedValue([]),
      hasUnpushedWork: vi.fn<ReleaseDeps["hasUnpushedWork"]>().mockResolvedValue(false),
      findRepoByName: vi
        .fn<ReleaseDeps["findRepoByName"]>()
        .mockReturnValue(stub<RepositoryConfig>({ branch: "develop" })),
      releaseWorker: vi.fn<ReleaseDeps["releaseWorker"]>().mockResolvedValue(),
      updateActiveChangeStatus: vi.fn<ReleaseDeps["updateActiveChangeStatus"]>(),
      clearActiveChange: vi.fn<ReleaseDeps["clearActiveChange"]>(),
      setIdleBar: vi.fn<ReleaseDeps["setIdleBar"]>().mockResolvedValue(),
    };
  });

  function expectNothingReleased(): void {
    expect(deps.releaseWorker).not.toHaveBeenCalled();
    expect(deps.updateActiveChangeStatus).not.toHaveBeenCalled();
    expect(deps.clearActiveChange).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  }

  it("is busy while a recording runs", async () => {
    deps.isRecording.mockReturnValue(true);
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("busy");
    expect(deps.isRecording).toHaveBeenCalledWith("C_CODE");
    expect(deps.claimChannelLaunch).not.toHaveBeenCalled();
    expectNothingReleased();
  });

  it("is busy when a launch holds the channel", async () => {
    deps.claimChannelLaunch.mockReturnValue(false);
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("busy");
    expect(deps.claimChannelLaunch).toHaveBeenCalledWith("C_CODE");
    expect(deps.releaseChannelLaunch).not.toHaveBeenCalled();
    expect(deps.resolveChannelChange).not.toHaveBeenCalled();
    expectNothingReleased();
  });

  it("has no session when the channel has no change", async () => {
    deps.resolveChannelChange.mockResolvedValue(null);
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("no_session");
    expect(deps.resolveChannelChange).toHaveBeenCalledWith(ENTRY);
    expect(deps.releaseChannelLaunch).toHaveBeenCalledWith("C_CODE");
    expectNothingReleased();
  });

  it("has no session when the change completed", async () => {
    deps.resolveChannelChange.mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "completed" }),
    });
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("no_session");
    expectNothingReleased();
  });

  it("is busy when another session holds the branch", async () => {
    deps.resolveChannelChange.mockResolvedValue({ heldElsewhere: true });
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("busy");
    expect(deps.releaseChannelLaunch).toHaveBeenCalledWith("C_CODE");
    expectNothingReleased();
  });

  it("is busy while a run is live", async () => {
    deps.resolveChannelChange.mockResolvedValue({
      change: stub<ActiveChangeState>({
        status: "pr_created",
        handle: stub<NonNullable<ActiveChangeState["handle"]>>({}),
      }),
    });
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("busy");
    expect(deps.findWorkerByBranch).not.toHaveBeenCalled();
    expectNothingReleased();
  });

  it("is busy while a run waits for capacity", async () => {
    deps.resolveChannelChange.mockResolvedValue({
      change: stub<ActiveChangeState>({
        status: "pr_created",
        waiting: stub<NonNullable<ActiveChangeState["waiting"]>>({}),
      }),
    });
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("busy");
    expectNothingReleased();
  });

  it.each(["executing", "reviewing", "merging"] as const)(
    "is busy while the change is %s",
    async (status) => {
      deps.resolveChannelChange.mockResolvedValue({
        change: stub<ActiveChangeState>({ status }),
      });
      await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("busy");
      expectNothingReleased();
    },
  );

  it("refuses with the dirty files and releases nothing", async () => {
    deps.getDirtyTrackedFiles.mockResolvedValue(["src/a.ts", "src/b.ts"]);
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toEqual({
      dirty: ["src/a.ts", "src/b.ts"],
    });
    expect(deps.findWorkerByBranch).toHaveBeenCalledWith("my-repo", "clack/fix/x");
    expect(deps.getDirtyTrackedFiles).toHaveBeenCalledWith(WORKER);
    expect(deps.hasUnpushedWork).not.toHaveBeenCalled();
    expectNothingReleased();
  });

  it("refuses unpushed work and releases nothing", async () => {
    deps.hasUnpushedWork.mockResolvedValue(true);
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("unpushed");
    expect(deps.findRepoByName).toHaveBeenCalledWith("my-repo");
    expect(deps.hasUnpushedWork).toHaveBeenCalledWith(WORKER, "clack/fix/x", "develop");
    expectNothingReleased();
  });

  it("checks unpushed work against main when the repo has no branch", async () => {
    deps.findRepoByName.mockReturnValue(undefined);
    await releaseWorkSession(client, ENTRY, "U_DEV", deps);
    expect(deps.hasUnpushedWork).toHaveBeenCalledWith(WORKER, "clack/fix/x", "main");
  });

  it("reports a failed release and leaves the change alone", async () => {
    deps.releaseWorker.mockRejectedValue(new Error("worktree locked"));
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toEqual({
      failed: "worktree locked",
    });
    expect(deps.updateActiveChangeStatus).not.toHaveBeenCalled();
    expect(deps.clearActiveChange).not.toHaveBeenCalled();
    expect(deps.setIdleBar).not.toHaveBeenCalled();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
    expect(deps.releaseChannelLaunch).toHaveBeenCalledWith("C_CODE");
  });

  it("frees the worker, ends the change, resets the bar and posts in the channel", async () => {
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("released");
    expect(deps.releaseWorker).toHaveBeenCalledWith(WORKER, "discarded");
    expect(deps.updateActiveChangeStatus).toHaveBeenCalledWith(
      "sess-front",
      "completed",
      "Work session released from the code channel",
    );
    expect(deps.clearActiveChange).toHaveBeenCalledWith("sess-front");
    expect(deps.updateActiveChangeStatus.mock.invocationCallOrder[0]).toBeLessThan(
      deps.clearActiveChange.mock.invocationCallOrder[0] ?? 0,
    );
    expect(deps.setIdleBar).toHaveBeenCalledWith(client, ENTRY);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_CODE",
      text: t("codeChannels.release_done", { who: "<@U_DEV>" }),
    });
    expect(deps.releaseChannelLaunch).toHaveBeenCalledWith("C_CODE");
  });

  it("ends the change when its worktree is already detached", async () => {
    deps.findWorkerByBranch.mockReturnValue(null);
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("released");
    expect(deps.getDirtyTrackedFiles).not.toHaveBeenCalled();
    expect(deps.releaseWorker).not.toHaveBeenCalled();
    expect(deps.clearActiveChange).toHaveBeenCalledWith("sess-front");
    expect(deps.setIdleBar).toHaveBeenCalledWith(client, ENTRY);
  });

  it("logs a failed channel post and still reports released", async () => {
    client.chat.postMessage.mockRejectedValue(new Error("channel_not_found"));
    const warn = vi.spyOn(logger, "warn");
    await expect(releaseWorkSession(client, ENTRY, "U_DEV", deps)).resolves.toBe("released");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("channel_not_found"));
  });
});

describe("hasUnpushedWork", () => {
  let raw: ReturnType<typeof vi.fn<GitInstance["raw"]>>;

  beforeEach(() => {
    raw = vi.fn<GitInstance["raw"]>();
    vi.mocked(getGitInstance).mockReturnValue(stub<GitInstance>({ raw }));
  });

  it("is true when HEAD is ahead of the remote branch", async () => {
    raw.mockResolvedValue("2\n");
    await expect(hasUnpushedWork(WORKER, "clack/fix/x", "main")).resolves.toBe(true);
    expect(getGitInstance).toHaveBeenCalledWith("/wt/w1");
    expect(raw).toHaveBeenCalledWith(["rev-list", "--count", "origin/clack/fix/x..HEAD"]);
    expect(hasUnpushedCommits).not.toHaveBeenCalled();
  });

  it("is false when HEAD matches the remote branch", async () => {
    raw.mockResolvedValue("0\n");
    await expect(hasUnpushedWork(WORKER, "clack/fix/x", "main")).resolves.toBe(false);
  });

  it("compares with the default branch when the remote branch is missing", async () => {
    raw.mockRejectedValue(new Error("unknown revision"));
    vi.mocked(hasUnpushedCommits).mockResolvedValue(true);
    await expect(hasUnpushedWork(WORKER, "clack/fix/x", "develop")).resolves.toBe(true);
    expect(hasUnpushedCommits).toHaveBeenCalledWith(WORKER, "develop");
  });
});
