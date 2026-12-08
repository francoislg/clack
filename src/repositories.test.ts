import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import {
  getGitInstance,
  setTokenFreeRemote,
  getAuthenticatedGit,
  cloneRepository,
  syncRepository,
  syncAllRepositories,
  initializeRepositories,
  startSyncScheduler,
  stopSyncScheduler,
  setRepositoriesDeps,
  resetRepositoriesDeps,
  type RepositoriesDeps,
} from "./repositories.js";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockExistsSync = vi.fn<(path: string) => boolean>();
const mockMkdirSync = vi.fn<(path: string, opts?: { recursive: boolean }) => void>();

// Mock simple-git: simpleGit() returns a mock git instance
const mockGitClone = vi.fn<(url: string, path: string, opts?: string[]) => Promise<void>>();
const mockGitFetch = vi.fn<(remote: string, branch: string) => Promise<void>>();
const mockGitCheckout = vi.fn<(opts: string[]) => Promise<void>>();
const mockGitReset = vi.fn<(opts: string[]) => Promise<void>>();
const mockGitRemote = vi.fn<(opts: string[]) => Promise<void>>();
const mockGitRevparse = vi.fn<(opts: string[]) => Promise<string>>();
const mockGitEnv = vi.fn<(env: Record<string, string | undefined>) => unknown>();

interface MockGitInstance {
  clone: typeof mockGitClone;
  fetch: typeof mockGitFetch;
  checkout: typeof mockGitCheckout;
  reset: typeof mockGitReset;
  remote: typeof mockGitRemote;
  revparse: typeof mockGitRevparse;
  env: typeof mockGitEnv;
}

const mockGitInstance: MockGitInstance = {
  clone: mockGitClone,
  fetch: mockGitFetch,
  checkout: mockGitCheckout,
  reset: mockGitReset,
  remote: mockGitRemote,
  revparse: mockGitRevparse,
  env: mockGitEnv,
};

interface SimpleGitOptions {
  baseDir?: string;
  unsafe?: { allowUnsafeConfigEnvCount?: boolean };
}

const TOKEN = "ghs_SECRET_TOKEN";
const AUTH_ENV = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
  GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${TOKEN}`,
  GIT_TERMINAL_PROMPT: "0",
};

/** Every argument passed to any git method, flattened to strings. */
function allGitArgs(): string[] {
  return [mockGitClone, mockGitFetch, mockGitCheckout, mockGitReset, mockGitRemote].flatMap((fn) =>
    fn.mock.calls.flatMap((call) => call.flat().map(String)),
  );
}

// Mock config module
const mockGetConfig = vi.fn<
  () => {
    repositories: Array<{ name: string; url: string; description: string; branch?: string }>;
    git: { pullIntervalMinutes: number; shallowClone: boolean; cloneDepth: number };
  }
>();
const mockGetRepositoriesDir = vi.fn<() => string>();

// Mock github module
const mockGetTokenFreeCloneUrl = vi.fn<RepositoriesDeps["getTokenFreeCloneUrl"]>();
const mockGetGitAuthEnv = vi.fn<RepositoriesDeps["getGitAuthEnv"]>();
const mockBuildMcpServerEnv = vi.fn<RepositoriesDeps["buildMcpServerEnv"]>();
const SUBPROCESS_ENV = { PATH: "/usr/bin", ...AUTH_ENV };

const mockSimpleGit = vi.fn<(opts?: SimpleGitOptions) => MockGitInstance>(() => mockGitInstance);

function makeDeps(): RepositoriesDeps {
  return {
    existsSync: mockExistsSync as RepositoriesDeps["existsSync"],
    mkdirSync: mockMkdirSync as Function as RepositoriesDeps["mkdirSync"],
    simpleGit: mockSimpleGit as Function as RepositoriesDeps["simpleGit"],
    getConfig: mockGetConfig as () => void as RepositoriesDeps["getConfig"],
    getRepositoriesDir: mockGetRepositoriesDir,
    getTokenFreeCloneUrl: mockGetTokenFreeCloneUrl,
    getGitAuthEnv: mockGetGitAuthEnv,
    buildMcpServerEnv: mockBuildMcpServerEnv,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRepo(
  overrides?: Partial<{ name: string; url: string; description: string; branch: string }>,
) {
  return {
    name: "test-repo",
    url: "https://github.com/org/test-repo.git",
    description: "A test repository",
    ...overrides,
  };
}

function defaultConfig(
  overrides?: Partial<{
    shallowClone: boolean;
    cloneDepth: number;
    pullIntervalMinutes: number;
    repositories: Array<{ name: string; url: string; description: string; branch?: string }>;
  }>,
) {
  return {
    repositories: overrides?.repositories ?? [makeRepo()],
    git: {
      pullIntervalMinutes: overrides?.pullIntervalMinutes ?? 60,
      shallowClone: overrides?.shallowClone ?? true,
      cloneDepth: overrides?.cloneDepth ?? 1,
    },
  };
}

function resetAllMocks(): void {
  mockExistsSync.mockClear();
  mockMkdirSync.mockClear();
  mockGitClone.mockClear();
  mockGitFetch.mockClear();
  mockGitCheckout.mockClear();
  mockGitReset.mockClear();
  mockGitRemote.mockClear();
  mockGitRevparse.mockClear();
  mockSimpleGit.mockClear();
  mockGetConfig.mockClear();
  mockGetRepositoriesDir.mockClear();
  mockGitEnv.mockClear();
  mockGetTokenFreeCloneUrl.mockClear();
  mockGetGitAuthEnv.mockClear();
  mockBuildMcpServerEnv.mockClear();

  // Defaults
  mockExistsSync.mockImplementation(() => false);
  mockMkdirSync.mockImplementation(() => {});
  mockGetRepositoriesDir.mockImplementation(() => "/data/repositories");
  mockGetConfig.mockImplementation(() => defaultConfig());
  mockGetTokenFreeCloneUrl.mockImplementation(() => "https://github.com/org/test-repo.git");
  mockGetGitAuthEnv.mockImplementation(async () => AUTH_ENV);
  mockBuildMcpServerEnv.mockImplementation(() => SUBPROCESS_ENV);
  mockGitEnv.mockImplementation(() => mockGitInstance);
  mockGitClone.mockImplementation(async () => {});
  mockGitFetch.mockImplementation(async () => {});
  mockGitCheckout.mockImplementation(async () => {});
  mockGitReset.mockImplementation(async () => {});
  mockGitRemote.mockImplementation(async () => {});
  // By default every instance's folder is its own repository root.
  mockGitRevparse.mockImplementation(async () => `${mockSimpleGit.mock.lastCall?.[0]?.baseDir}\n`);

  resetRepositoriesDeps();
}

// ---------------------------------------------------------------------------
// getGitInstance
// ---------------------------------------------------------------------------

describe("getGitInstance", () => {
  beforeEach(resetAllMocks);

  it("calls simpleGit with empty options when no baseDir provided", () => {
    setRepositoriesDeps(makeDeps());
    getGitInstance();
    assert.equal(mockSimpleGit.mock.calls.length, 1);
    const args = mockSimpleGit.mock.calls[0][0] as SimpleGitOptions;
    assert.equal(args.baseDir, undefined);
  });

  it("calls simpleGit with baseDir when provided", () => {
    setRepositoriesDeps(makeDeps());
    getGitInstance("/some/path");
    assert.equal(mockSimpleGit.mock.calls.length, 1);
    const args = mockSimpleGit.mock.calls[0][0] as SimpleGitOptions;
    assert.equal(args.baseDir, "/some/path");
  });
});

// ---------------------------------------------------------------------------
// setTokenFreeRemote
// ---------------------------------------------------------------------------

describe("setTokenFreeRemote", () => {
  beforeEach(resetAllMocks);

  it("sets origin to the token-free URL in the repo", async () => {
    setRepositoriesDeps(makeDeps());

    await setTokenFreeRemote("/repo/path", "https://github.com/org/repo.git");

    assert.deepEqual(mockGetTokenFreeCloneUrl.mock.calls, [["https://github.com/org/repo.git"]]);
    assert.deepEqual(mockGitRemote.mock.calls, [
      [["set-url", "origin", "https://github.com/org/test-repo.git"]],
    ]);
    assert.deepEqual(mockSimpleGit.mock.calls, [[{ baseDir: "/repo/path" }]]);
  });

  it("refuses a folder git resolves to a repository above it, leaving origin alone", async () => {
    setRepositoriesDeps(makeDeps());
    mockGitRevparse.mockResolvedValue("/clack\n");

    await assert.rejects(
      setTokenFreeRemote("/clack/data/worktrees/repo/branch", "https://github.com/org/repo.git"),
      /is not a repository root \(git resolved it to \/clack\)/,
    );
    assert.deepEqual(mockGitRevparse.mock.calls, [[["--show-toplevel"]]]);
    assert.equal(mockGitRemote.mock.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------
// getAuthenticatedGit
// ---------------------------------------------------------------------------

describe("getAuthenticatedGit", () => {
  beforeEach(resetAllMocks);

  it("leaves origin token-free and returns an instance carrying the auth env", async () => {
    setRepositoriesDeps(makeDeps());

    const git = await getAuthenticatedGit("/repo/path", "https://github.com/org/repo.git");

    assert.equal(git, mockGitInstance);
    assert.deepEqual(mockGitRemote.mock.calls, [
      [["set-url", "origin", "https://github.com/org/test-repo.git"]],
    ]);
    assert.deepEqual(mockGetGitAuthEnv.mock.calls, [["https://github.com/org/repo.git", {}]]);
    assert.deepEqual(mockSimpleGit.mock.calls.at(-1), [
      { baseDir: "/repo/path", unsafe: { allowUnsafeConfigEnvCount: true } },
    ]);
    assert.deepEqual(mockBuildMcpServerEnv.mock.calls, [[AUTH_ENV]]);
    assert.deepEqual(mockGitEnv.mock.calls, [[SUBPROCESS_ENV]]);
    assert.ok(!allGitArgs().some((arg) => arg.includes(TOKEN)));
  });

  it("passes the scoped option to getGitAuthEnv", async () => {
    setRepositoriesDeps(makeDeps());

    await getAuthenticatedGit("/repo/path", "https://github.com/org/repo.git", { scoped: true });

    assert.deepEqual(mockGetGitAuthEnv.mock.calls, [
      ["https://github.com/org/repo.git", { scoped: true }],
    ]);
  });
});

// ---------------------------------------------------------------------------
// cloneRepository
// ---------------------------------------------------------------------------

describe("cloneRepository", () => {
  beforeEach(resetAllMocks);

  it("creates the repositories directory if it does not exist", async () => {
    // First call (reposDir) returns false, second call (repoPath) returns false
    let _callCount = 0;
    mockExistsSync.mockImplementation(() => {
      _callCount++;
      return false;
    });
    setRepositoriesDeps(makeDeps());

    await cloneRepository(makeRepo());

    assert.equal(mockMkdirSync.mock.calls.length, 1);
    const mkdirArgs = mockMkdirSync.mock.calls[0];
    assert.equal(mkdirArgs[0], "/data/repositories");
  });

  it("skips cloning if the repository directory already exists", async () => {
    let callCount = 0;
    mockExistsSync.mockImplementation(() => {
      callCount++;
      // First call: reposDir (doesn't matter), Second call: repoPath exists
      return callCount >= 2;
    });
    setRepositoriesDeps(makeDeps());

    await cloneRepository(makeRepo());

    assert.equal(mockGitClone.mock.calls.length, 0);
  });

  it("clones with shallow clone options when configured", async () => {
    mockGetConfig.mockImplementation(() => defaultConfig({ shallowClone: true, cloneDepth: 5 }));
    setRepositoriesDeps(makeDeps());

    await cloneRepository(makeRepo());

    assert.equal(mockGitClone.mock.calls.length, 1);
    const cloneArgs = mockGitClone.mock.calls[0];
    const options = cloneArgs[2] as string[];
    assert.ok(options.includes("--depth"));
    assert.ok(options.includes("5"));
  });

  it("clones without shallow options when shallowClone is false", async () => {
    mockGetConfig.mockImplementation(() => defaultConfig({ shallowClone: false }));
    setRepositoriesDeps(makeDeps());

    await cloneRepository(makeRepo());

    assert.equal(mockGitClone.mock.calls.length, 1);
    const options = mockGitClone.mock.calls[0][2] as string[];
    assert.ok(!options.includes("--depth"));
  });

  it("includes --branch option when repo has a branch configured", async () => {
    setRepositoriesDeps(makeDeps());
    await cloneRepository(makeRepo({ branch: "develop" }));

    assert.equal(mockGitClone.mock.calls.length, 1);
    const options = mockGitClone.mock.calls[0][2] as string[];
    assert.ok(options.includes("--branch"));
    assert.ok(options.includes("develop"));
  });

  it("does not include --branch option when no branch configured", async () => {
    setRepositoriesDeps(makeDeps());
    await cloneRepository(makeRepo());

    assert.equal(mockGitClone.mock.calls.length, 1);
    const options = mockGitClone.mock.calls[0][2] as string[];
    assert.ok(!options.includes("--branch"));
  });

  it("clones the token-free URL with the installation auth env", async () => {
    setRepositoriesDeps(makeDeps());

    await cloneRepository(makeRepo());

    assert.equal(mockGitClone.mock.calls.length, 1);
    assert.equal(mockGitClone.mock.calls[0][0], "https://github.com/org/test-repo.git");
    assert.deepEqual(mockGetGitAuthEnv.mock.calls, [["https://github.com/org/test-repo.git"]]);
    assert.deepEqual(mockSimpleGit.mock.calls, [[{ unsafe: { allowUnsafeConfigEnvCount: true } }]]);
    assert.equal(mockGitEnv.mock.calls[0][0].GIT_CONFIG_VALUE_0, AUTH_ENV.GIT_CONFIG_VALUE_0);
    assert.ok(!allGitArgs().some((arg) => arg.includes(TOKEN)));
  });

  it("clones to the correct repo path", async () => {
    setRepositoriesDeps(makeDeps());
    await cloneRepository(makeRepo({ name: "my-project" }));

    assert.equal(mockGitClone.mock.calls.length, 1);
    const repoPath = mockGitClone.mock.calls[0][1];
    assert.ok(repoPath.endsWith("my-project") && /[\\/]my-project$/.test(repoPath));
  });
});

// ---------------------------------------------------------------------------
// syncRepository
// ---------------------------------------------------------------------------

describe("syncRepository", () => {
  beforeEach(resetAllMocks);

  it("falls back to cloneRepository when repo path does not exist", async () => {
    // existsSync returns false for repoPath (first call in syncRepository)
    // then also for subsequent calls in cloneRepository
    mockExistsSync.mockImplementation(() => false);
    setRepositoriesDeps(makeDeps());

    await syncRepository(makeRepo());

    // Should have cloned since the repo didn't exist
    assert.equal(mockGitClone.mock.calls.length, 1);
    // Should NOT have fetched (sync path was not taken)
    assert.equal(mockGitFetch.mock.calls.length, 0);
  });

  it("fetches, checkouts, and resets when repo exists", async () => {
    let callCount = 0;
    mockExistsSync.mockImplementation(() => {
      callCount++;
      return callCount === 1; // First call in syncRepository: repo exists
    });
    setRepositoriesDeps(makeDeps());

    await syncRepository(makeRepo());

    assert.equal(mockGitFetch.mock.calls.length, 1);
    assert.equal(mockGitCheckout.mock.calls.length, 1);
    assert.equal(mockGitReset.mock.calls.length, 1);
  });

  it("uses the repo branch or defaults to main", async () => {
    mockExistsSync.mockImplementation(() => true);
    setRepositoriesDeps(makeDeps());

    await syncRepository(makeRepo({ branch: "develop" }));

    // fetch should use the branch
    const fetchArgs = mockGitFetch.mock.calls[0];
    assert.equal(fetchArgs[0], "origin");
    assert.equal(fetchArgs[1], "develop");

    // checkout should force-checkout the branch
    const checkoutArgs = mockGitCheckout.mock.calls[0][0];
    assert.deepEqual(checkoutArgs, ["-f", "develop"]);

    // reset should target origin/<branch>
    const resetArgs = mockGitReset.mock.calls[0][0];
    assert.deepEqual(resetArgs, ["--hard", "origin/develop"]);
  });

  it("defaults to main branch when no branch specified", async () => {
    mockExistsSync.mockImplementation(() => true);
    setRepositoriesDeps(makeDeps());

    await syncRepository(makeRepo());

    const fetchArgs = mockGitFetch.mock.calls[0];
    assert.equal(fetchArgs[1], "main");
  });

  it("fetches through the authenticated instance with a token-free origin", async () => {
    mockExistsSync.mockImplementation(() => true);
    setRepositoriesDeps(makeDeps());

    await syncRepository(makeRepo());

    assert.deepEqual(mockGitRemote.mock.calls, [
      [["set-url", "origin", "https://github.com/org/test-repo.git"]],
    ]);
    assert.deepEqual(mockGetGitAuthEnv.mock.calls, [["https://github.com/org/test-repo.git", {}]]);
    assert.equal(mockGitEnv.mock.calls.length, 1);
    assert.ok(
      mockGitEnv.mock.invocationCallOrder[0] < mockGitFetch.mock.invocationCallOrder[0],
      "auth env is set before the fetch",
    );
    assert.ok(!allGitArgs().some((arg) => arg.includes(TOKEN)));
  });
});

// ---------------------------------------------------------------------------
// syncAllRepositories
// ---------------------------------------------------------------------------

describe("syncAllRepositories", () => {
  beforeEach(resetAllMocks);

  it("syncs all repositories from config", async () => {
    const repos = [makeRepo({ name: "repo-a" }), makeRepo({ name: "repo-b" })];
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: repos }));
    // All repos exist
    mockExistsSync.mockImplementation(() => true);
    setRepositoriesDeps(makeDeps());

    await syncAllRepositories();

    // Each sync calls fetch once
    assert.equal(mockGitFetch.mock.calls.length, 2);
  });

  it("continues syncing remaining repositories when one fails", async () => {
    const repos = [makeRepo({ name: "repo-a" }), makeRepo({ name: "repo-b" })];
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: repos }));
    mockExistsSync.mockImplementation(() => true);

    // First fetch fails, second succeeds
    let fetchCount = 0;
    mockGitFetch.mockImplementation(async () => {
      fetchCount++;
      if (fetchCount === 1) throw new Error("Network error");
    });
    setRepositoriesDeps(makeDeps());

    // Should not throw
    await syncAllRepositories();

    // Both repos were attempted
    assert.equal(fetchCount, 2);
  });

  it("handles empty repository list", async () => {
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: [] }));
    setRepositoriesDeps(makeDeps());

    await syncAllRepositories();

    assert.equal(mockGitFetch.mock.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------
// initializeRepositories
// ---------------------------------------------------------------------------

describe("initializeRepositories", () => {
  beforeEach(resetAllMocks);

  it("creates the repositories directory if it does not exist", async () => {
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: [] }));
    setRepositoriesDeps(makeDeps());

    await initializeRepositories();

    assert.equal(mockMkdirSync.mock.calls.length, 1);
    assert.equal(mockMkdirSync.mock.calls[0][0], "/data/repositories");
  });

  it("skips mkdir when the repositories directory already exists", async () => {
    mockExistsSync.mockImplementation(() => true);
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: [] }));
    setRepositoriesDeps(makeDeps());

    await initializeRepositories();

    assert.equal(mockMkdirSync.mock.calls.length, 0);
  });

  it("clones all configured repositories", async () => {
    const repos = [makeRepo({ name: "repo-a" }), makeRepo({ name: "repo-b" })];
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: repos }));
    setRepositoriesDeps(makeDeps());

    await initializeRepositories();

    assert.equal(mockGitClone.mock.calls.length, 2);
  });

  it("continues cloning when one repository fails", async () => {
    const repos = [makeRepo({ name: "repo-a" }), makeRepo({ name: "repo-b" })];
    mockGetConfig.mockImplementation(() => defaultConfig({ repositories: repos }));

    let cloneCount = 0;
    mockGitClone.mockImplementation(async () => {
      cloneCount++;
      if (cloneCount === 1) throw new Error("Clone failed");
    });
    setRepositoriesDeps(makeDeps());

    await initializeRepositories();

    // Both repos were attempted
    assert.equal(cloneCount, 2);
  });
});

// ---------------------------------------------------------------------------
// startSyncScheduler / stopSyncScheduler
// ---------------------------------------------------------------------------

describe("startSyncScheduler", () => {
  beforeEach(resetAllMocks);

  afterEach(() => {
    stopSyncScheduler();
  });

  it("starts a scheduler based on config interval", () => {
    mockGetConfig.mockImplementation(() => defaultConfig({ pullIntervalMinutes: 30 }));
    setRepositoriesDeps(makeDeps());

    assert.doesNotThrow(() => startSyncScheduler());

    // Clean up
    stopSyncScheduler();
  });
});

describe("stopSyncScheduler", () => {
  beforeEach(resetAllMocks);

  it("stops the scheduler without error when not started", () => {
    assert.doesNotThrow(() => stopSyncScheduler());
  });

  it("stops the scheduler when running", () => {
    mockGetConfig.mockImplementation(() => defaultConfig({ pullIntervalMinutes: 60 }));
    setRepositoriesDeps(makeDeps());
    startSyncScheduler();
    stopSyncScheduler();
    // Calling again should be safe
    assert.doesNotThrow(() => stopSyncScheduler());
  });
});
