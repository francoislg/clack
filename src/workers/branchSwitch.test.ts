import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import type { RepositoryConfig } from "../config.js";
import type { Worker } from "./types.js";
import { RemoteBranchNotFound, RemoteBranchUnreachable } from "./errors.js";
import { forceResetBranch, switchBranch, switchToDefault } from "./branchSwitch.js";
import { getAuthenticatedGit } from "../repositories.js";

// Per-test knobs for the fake git boundary: which remote branches exist, the captured
// `checkout -B <branch> <base>` base, an optional error the targeted fetch throws, an
// optional error `checkout -B` throws, and what `rev-parse --abbrev-ref HEAD` returns.
const gitState = vi.hoisted(() => ({
  remotes: [] as string[],
  checkoutBase: "",
  fetchError: null as Error | null,
  checkoutError: null as Error | null,
  head: "HEAD",
  fetch: vi.fn<(args: string[]) => Promise<string>>(),
  raw: vi.fn<(args: string[]) => Promise<void>>(),
}));

vi.mock("../repositories.js", () => {
  const makeFakeGit = () => ({
    fetch: async (args: string[]) => {
      await gitState.fetch(args);
      // Only the targeted resume fetch (origin <refspecs>) honors the error knob.
      if (gitState.fetchError && args[0] === "origin") {
        throw gitState.fetchError;
      }
      return "";
    },
    branchLocal: async () => ({ all: [] as string[] }),
    branch: async (args: string[]) => {
      if (args.includes("-r")) return { all: gitState.remotes };
      return { all: [] as string[] };
    },
    raw: async (args: string[]) => {
      await gitState.raw(args);
      if (args[0] === "checkout" && args[1] === "-B") {
        gitState.checkoutBase = args[3];
        if (gitState.checkoutError) throw gitState.checkoutError;
      }
      if (args[0] === "rev-parse") return `${gitState.head}\n`;
      return "";
    },
  });
  return {
    getAuthenticatedGit: vi.fn(async () => makeFakeGit()),
  };
});

// quarantine.getDirtyTrackedFiles → clean, so the switch proceeds.
vi.mock("./quarantine.js", () => ({
  getDirtyTrackedFiles: async () => [],
  writeQuarantineRecord: () => {},
}));

beforeEach(() => {
  gitState.checkoutError = null;
  gitState.head = "HEAD";
  gitState.raw = vi.fn<(args: string[]) => Promise<void>>().mockResolvedValue();
});

function makeWorker(): Worker {
  return {
    id: "worker-1",
    repo: "test-repo",
    worktreePath: "/tmp/worker-1",
    currentBranch: "main",
    status: "busy",
    setupComplete: true,
    setupVersionHash: null,
    claimedBy: "s1",
    lastUsedAt: new Date(0),
    createdAt: new Date(0),
  };
}

const repo: RepositoryConfig = {
  name: "test-repo",
  url: "https://github.com/org/test-repo.git",
  description: "t",
  branch: "main",
};

describe("switchBranch resume-from-remote-branch", () => {
  beforeEach(() => {
    gitState.remotes = [];
    gitState.checkoutBase = "";
    gitState.fetchError = null;
    gitState.fetch = vi.fn<(args: string[]) => Promise<string>>().mockResolvedValue("");
  });

  it("default (no resume) bases the branch on origin/<default>", async () => {
    await switchBranch(makeWorker(), repo, "clack/feat/new");
    assert.equal(gitState.checkoutBase, "origin/main");
    assert.deepEqual(gitState.fetch.mock.calls, [[["--all"]]]);
  });

  it("resume fetches the default branch and the PR branch in one force-updating fetch", async () => {
    gitState.remotes = ["origin/main", "origin/clack/fix/pr-88"];
    await switchBranch(makeWorker(), repo, "clack/fix/pr-88", true);
    assert.deepEqual(gitState.fetch.mock.calls, [
      [
        [
          "origin",
          "+main:refs/remotes/origin/main",
          "+clack/fix/pr-88:refs/remotes/origin/clack/fix/pr-88",
        ],
      ],
    ]);
  });

  it("resume bases on the branch's own remote head when it exists", async () => {
    gitState.remotes = ["origin/main", "origin/clack/fix/pr-88"];
    await switchBranch(makeWorker(), repo, "clack/fix/pr-88", true);
    assert.equal(gitState.checkoutBase, "origin/clack/fix/pr-88");
  });

  it("resume throws RemoteBranchNotFound when the remote branch is gone (never clobbers)", async () => {
    gitState.remotes = ["origin/main"];
    await assert.rejects(
      () => switchBranch(makeWorker(), repo, "clack/fix/deleted", true),
      RemoteBranchNotFound,
    );
    assert.equal(gitState.checkoutBase, "", "must not have checked anything out");
  });

  it("resume throws RemoteBranchNotFound when the targeted fetch reports a missing ref", async () => {
    gitState.remotes = ["origin/main"];
    gitState.fetchError = new Error("fatal: couldn't find remote ref clack/fix/deleted");
    await assert.rejects(
      () => switchBranch(makeWorker(), repo, "clack/fix/deleted", true),
      RemoteBranchNotFound,
    );
    assert.equal(gitState.checkoutBase, "");
  });

  it("resume throws RemoteBranchUnreachable when the fetch fails for another reason", async () => {
    gitState.remotes = ["origin/main"];
    gitState.fetchError = new Error("fatal: unable to access remote: Connection timed out");
    await assert.rejects(
      () => switchBranch(makeWorker(), repo, "clack/fix/pr-88", true),
      RemoteBranchUnreachable,
    );
    assert.equal(gitState.checkoutBase, "");
  });
});

describe("switchBranch after a failed checkout", () => {
  const hookFailure = new Error("post-checkout hook exited with status 1");

  beforeEach(() => {
    gitState.remotes = [];
    gitState.checkoutBase = "";
    gitState.fetchError = null;
    gitState.checkoutError = hookFailure;
    gitState.fetch = vi.fn<(args: string[]) => Promise<string>>().mockResolvedValue("");
  });

  it("rethrows the checkout error", async () => {
    await assert.rejects(() => switchBranch(makeWorker(), repo, "clack/feat/new"), hookFailure);
  });

  it("puts the folder back on origin/<default> and deletes the half-made branch", async () => {
    await assert.rejects(() => switchBranch(makeWorker(), repo, "clack/feat/new"));
    const calls = gitState.raw.mock.calls.map(([args]) => args);
    const failedAt = calls.findIndex((args) => args[0] === "checkout" && args[1] === "-B");
    assert.deepEqual(calls.slice(failedAt + 1), [
      ["checkout", "--detach", "origin/main"],
      ["branch", "-D", "clack/feat/new"],
      ["rev-parse", "--abbrev-ref", "HEAD"],
    ]);
  });

  it("leaves currentBranch null when the folder ends detached", async () => {
    const worker = makeWorker();
    await assert.rejects(() => switchBranch(worker, repo, "clack/feat/new"));
    assert.equal(worker.currentBranch, null);
  });

  it("records the branch still on disk when the restore fails too", async () => {
    gitState.raw.mockImplementation(async (args) => {
      if (args[0] === "checkout" && args[1] === "--detach") throw hookFailure;
    });
    gitState.head = "clack/feat/new";
    const worker = makeWorker();
    await assert.rejects(() => switchBranch(worker, repo, "clack/feat/new"), hookFailure);
    assert.equal(worker.currentBranch, "clack/feat/new");
  });

  it("leaves currentBranch null when HEAD cannot be read", async () => {
    gitState.raw.mockImplementation(async (args) => {
      if (args[0] === "rev-parse") throw new Error("not a git repository");
    });
    const worker = makeWorker();
    await assert.rejects(() => switchBranch(worker, repo, "clack/feat/new"), hookFailure);
    assert.equal(worker.currentBranch, null);
  });
});

describe("branch switches run git through a repo-scoped authenticated instance", () => {
  const scopedCall = [["/tmp/worker-1", "https://github.com/org/test-repo.git", { scoped: true }]];

  beforeEach(() => {
    vi.mocked(getAuthenticatedGit).mockClear();
  });

  it("switchBranch", async () => {
    await switchBranch(makeWorker(), repo, "clack/feat/new");
    assert.deepEqual(vi.mocked(getAuthenticatedGit).mock.calls, scopedCall);
  });

  it("forceResetBranch", async () => {
    await forceResetBranch(makeWorker(), repo, "clack/feat/new");
    assert.deepEqual(vi.mocked(getAuthenticatedGit).mock.calls, scopedCall);
  });

  it("switchToDefault", async () => {
    await switchToDefault({ ...makeWorker(), currentBranch: "clack/feat/new" }, repo);
    assert.deepEqual(vi.mocked(getAuthenticatedGit).mock.calls, scopedCall);
  });
});
