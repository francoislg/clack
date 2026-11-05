import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  baselineTargetsFrom,
  invalidateBaselinesFor,
  isBaselineBuildInFlight,
  onTesterRunEnd,
  onTesterRunStart,
  rebuildBaseline,
  startBootBaselineBuilds,
  startSoftRestartBaselineBuilds,
  type BaselineRuntimeDeps,
} from "./runtime.js";
import { createBaselineRegistry, type BaselineRegistry } from "./state.js";
import { createBaselineQueue, type BaselineQueue } from "./queue.js";
import { baselineConfigFingerprint } from "./inputs.js";
import type { BaselineState } from "./types.js";
import {
  testerBaselineSchema,
  type ResolvedTesterServices,
  type SharedTesterServiceSpec,
  type TesterBaseline,
} from "../servicesConfig.js";
import type { EnsuredSharedService } from "../sharedServices.js";
import type { Config, RepositoryConfig } from "../../config.js";
import { stub } from "../../testStubs.js";

vi.mock("../../logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("./inputs.js", () => ({ baselineConfigFingerprint: vi.fn(() => "fp") }));

const REPO: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/org/my-repo.git",
  description: "Test repo",
  branch: "main",
};

const MYSQL: SharedTesterServiceSpec = {
  name: "mysql",
  image: "mysql:8",
  memoryMb: 384,
  port: 3306,
  slotIsolation: "mysql",
};
const TYPESENSE: SharedTesterServiceSpec = {
  name: "typesense",
  image: "typesense:27",
  memoryMb: 256,
  port: 8108,
  slotIsolation: "typesense",
  env: { TYPESENSE_API_KEY: "env-key" },
};
const REDIS: SharedTesterServiceSpec = {
  name: "redis",
  image: "redis:7",
  memoryMb: 64,
  port: 6379,
  slotIsolation: "redis",
};

const MYSQL_UP: EnsuredSharedService = {
  name: "mysql",
  host: "clack-svc-shared-mysql",
  port: 3306,
  image: "mysql:8",
  tmpfs: false,
  slotIsolation: "mysql",
  rootPassword: "root-pw",
};
const TYPESENSE_UP: EnsuredSharedService = {
  name: "typesense",
  host: "clack-svc-shared-typesense",
  port: 8108,
  image: "typesense:27",
  tmpfs: false,
  slotIsolation: "typesense",
};
const REDIS_S1: EnsuredSharedService = {
  name: "redis",
  slot: 1,
  host: "clack-svc-shared-redis-s1",
  port: 6379,
  image: "redis:7",
  tmpfs: false,
};
const REDIS_S2: EnsuredSharedService = { ...REDIS_S1, slot: 2, host: "clack-svc-shared-redis-s2" };

const ENABLED = stub<Config>({
  repositories: [REPO],
  tester: { enabled: true, dockerProxyUrl: "http://proxy:2375" },
});
const DISABLED = stub<Config>({ repositories: [REPO], tester: { enabled: false } });

function entries(...specs: SharedTesterServiceSpec[]): ResolvedTesterServices["shared"] {
  return specs.map((spec) => ({ entryName: spec.name, spec }));
}

const READY: BaselineState = {
  status: "ready",
  sha: "abc",
  builtAt: new Date(0),
  configFingerprint: "fp",
};

let baseline: TesterBaseline;
let registry: BaselineRegistry;
let queue: BaselineQueue;
let deps: {
  registry: BaselineRegistry;
  queue: BaselineQueue;
  activeRunCount: ReturnType<typeof vi.fn<BaselineRuntimeDeps["activeRunCount"]>>;
  fetchedDefaultBranchCommit: ReturnType<
    typeof vi.fn<BaselineRuntimeDeps["fetchedDefaultBranchCommit"]>
  >;
  getConfig: ReturnType<typeof vi.fn<BaselineRuntimeDeps["getConfig"]>>;
  findRepoByName: ReturnType<typeof vi.fn<BaselineRuntimeDeps["findRepoByName"]>>;
  loadResolvedTesterServices: ReturnType<
    typeof vi.fn<BaselineRuntimeDeps["loadResolvedTesterServices"]>
  >;
  ensureSharedServices: ReturnType<typeof vi.fn<BaselineRuntimeDeps["ensureSharedServices"]>>;
  buildBaseline: ReturnType<typeof vi.fn<BaselineRuntimeDeps["buildBaseline"]>>;
  activeRunsForRepo: ReturnType<typeof vi.fn<BaselineRuntimeDeps["activeRunsForRepo"]>>;
  getOwnerUserId: ReturnType<typeof vi.fn<BaselineRuntimeDeps["getOwnerUserId"]>>;
  sendOwnerDm: ReturnType<typeof vi.fn<BaselineRuntimeDeps["sendOwnerDm"]>>;
};

beforeEach(() => {
  baseline = testerBaselineSchema.parse({ build: "b", check: "c" });
  registry = createBaselineRegistry();
  queue = createBaselineQueue();
  vi.mocked(baselineConfigFingerprint).mockReturnValue("fp");
  deps = {
    registry,
    queue,
    activeRunCount: vi.fn<BaselineRuntimeDeps["activeRunCount"]>(() => 0),
    fetchedDefaultBranchCommit: vi.fn<BaselineRuntimeDeps["fetchedDefaultBranchCommit"]>(
      async () => "abc",
    ),
    getConfig: vi.fn<BaselineRuntimeDeps["getConfig"]>(() => ENABLED),
    findRepoByName: vi.fn<BaselineRuntimeDeps["findRepoByName"]>(() => REPO),
    loadResolvedTesterServices: vi.fn<BaselineRuntimeDeps["loadResolvedTesterServices"]>(() => ({
      ok: true,
      services: {
        run: [],
        shared: entries(MYSQL, TYPESENSE),
        sharedDeclared: [MYSQL, TYPESENSE],
        baseline,
      },
    })),
    ensureSharedServices: vi.fn<BaselineRuntimeDeps["ensureSharedServices"]>(async () => [
      MYSQL_UP,
      TYPESENSE_UP,
    ]),
    buildBaseline: vi.fn<BaselineRuntimeDeps["buildBaseline"]>(async () => null),
    activeRunsForRepo: vi.fn<BaselineRuntimeDeps["activeRunsForRepo"]>(() => 0),
    getOwnerUserId: vi.fn<BaselineRuntimeDeps["getOwnerUserId"]>(async () => "UOWNER"),
    sendOwnerDm: vi.fn<BaselineRuntimeDeps["sendOwnerDm"]>(async () => true),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("baselineTargetsFrom", () => {
  it("returns the mysql target alone", () => {
    assert.deepEqual(baselineTargetsFrom(entries(MYSQL), [MYSQL_UP], undefined), {
      mysql: { host: "clack-svc-shared-mysql", port: 3306, rootPassword: "root-pw" },
    });
  });

  it("adds typesense with the key from env", () => {
    const targets = baselineTargetsFrom(
      entries(MYSQL, TYPESENSE),
      [MYSQL_UP, TYPESENSE_UP],
      undefined,
    );
    assert.deepEqual(targets?.typesense, {
      host: "clack-svc-shared-typesense",
      port: 8108,
      apiKey: "env-key",
    });
  });

  it("adds typesense with the key from --api-key= args", () => {
    const spec: SharedTesterServiceSpec = { ...TYPESENSE, env: undefined, args: ["--api-key=x"] };
    const targets = baselineTargetsFrom(entries(MYSQL, spec), [MYSQL_UP, TYPESENSE_UP], undefined);
    assert.equal(targets?.typesense?.apiKey, "x");
  });

  it("throws when no typesense key is known", () => {
    const spec: SharedTesterServiceSpec = { ...TYPESENSE, env: undefined };
    assert.throws(
      () => baselineTargetsFrom(entries(MYSQL, spec), [MYSQL_UP, TYPESENSE_UP], undefined),
      /No API key known for shared service typesense/,
    );
  });

  it("throws when the declared typesense service is not running", () => {
    assert.throws(
      () => baselineTargetsFrom(entries(MYSQL, TYPESENSE), [MYSQL_UP], undefined),
      /Shared service typesense is not running/,
    );
  });

  it("matches redis by slot", () => {
    const targets = baselineTargetsFrom(entries(MYSQL, REDIS), [MYSQL_UP, REDIS_S1, REDIS_S2], 2);
    assert.deepEqual(targets?.redis, { host: "clack-svc-shared-redis-s2", port: 6379 });
  });

  it("omits redis without a slot", () => {
    const targets = baselineTargetsFrom(
      entries(MYSQL, REDIS),
      [MYSQL_UP, REDIS_S1, REDIS_S2],
      undefined,
    );
    assert.equal(targets?.redis, undefined);
  });

  it("returns null without a root password", () => {
    const { rootPassword: _omitted, ...noPassword } = MYSQL_UP;
    assert.equal(baselineTargetsFrom(entries(MYSQL), [noPassword], undefined), null);
  });
});

describe("rebuildBaseline", () => {
  it("loads nothing when the tester is disabled", async () => {
    deps.getConfig.mockReturnValue(DISABLED);
    await rebuildBaseline("my-repo", deps);
    expect(deps.loadResolvedTesterServices).not.toHaveBeenCalled();
  });

  it("loads nothing when the tester has no docker proxy", async () => {
    deps.getConfig.mockReturnValue(
      stub<Config>({ repositories: [REPO], tester: { enabled: true } }),
    );
    await rebuildBaseline("my-repo", deps);
    expect(deps.loadResolvedTesterServices).not.toHaveBeenCalled();
  });

  it("builds nothing and records no state when the services config is invalid", async () => {
    deps.loadResolvedTesterServices.mockReturnValue({ ok: false, error: "bad json" });
    await rebuildBaseline("my-repo", deps);
    expect(deps.ensureSharedServices).not.toHaveBeenCalled();
    assert.equal(registry.get("my-repo"), undefined);
  });

  it("marks the baseline building before ensuring the shared services", async () => {
    registry.set("my-repo", READY);
    deps.ensureSharedServices.mockImplementation(async () => {
      assert.deepEqual(registry.get("my-repo"), { status: "building" });
      return [MYSQL_UP, TYPESENSE_UP];
    });
    await rebuildBaseline("my-repo", deps);
    expect(deps.buildBaseline).toHaveBeenCalled();
  });

  it("records a failed state when the typesense key is unknown", async () => {
    const spec: SharedTesterServiceSpec = { ...TYPESENSE, env: undefined };
    deps.loadResolvedTesterServices.mockReturnValue({
      ok: true,
      services: { run: [], shared: entries(MYSQL, spec), sharedDeclared: [MYSQL, spec], baseline },
    });
    await rebuildBaseline("my-repo", deps);
    assert.deepEqual(registry.get("my-repo"), {
      status: "failed",
      error: "No API key known for shared service typesense",
    });
    expect(deps.buildBaseline).not.toHaveBeenCalled();
  });

  it("ensures nothing when the repo has no baseline", async () => {
    deps.loadResolvedTesterServices.mockReturnValue({
      ok: true,
      services: { run: [], shared: entries(MYSQL), sharedDeclared: [MYSQL], baseline: null },
    });
    await rebuildBaseline("my-repo", deps);
    expect(deps.ensureSharedServices).not.toHaveBeenCalled();
  });

  it("builds against the ensured shared services", async () => {
    await rebuildBaseline("my-repo", deps);

    expect(deps.ensureSharedServices).toHaveBeenCalledWith({
      instances: [{ spec: MYSQL }, { spec: TYPESENSE }],
      declared: [MYSQL, TYPESENSE],
      tester: ENABLED.tester,
      canRecreate: expect.any(Function),
    });
    expect(deps.buildBaseline).toHaveBeenCalledWith(
      {
        repo: REPO,
        baseline,
        targets: {
          mysql: { host: "clack-svc-shared-mysql", port: 3306, rootPassword: "root-pw" },
          typesense: { host: "clack-svc-shared-typesense", port: 8108, apiKey: "env-key" },
        },
        configFingerprint: "fp",
      },
      expect.objectContaining({ registry }),
    );
    expect(baselineConfigFingerprint).toHaveBeenCalledWith(baseline, [MYSQL, TYPESENSE]);
  });

  it("lets the shared services be recreated only while no repo has an active run", async () => {
    await rebuildBaseline("my-repo", deps);
    const { canRecreate } = deps.ensureSharedServices.mock.calls[0][0];
    assert.equal(canRecreate(), true);
    deps.activeRunCount.mockReturnValue(1);
    assert.equal(canRecreate(), false);
  });

  it("records a failed state when ensuring throws", async () => {
    deps.ensureSharedServices.mockRejectedValue(new Error("launcher down"));
    await assert.doesNotReject(rebuildBaseline("my-repo", deps));
    assert.deepEqual(registry.get("my-repo"), { status: "failed", error: "launcher down" });
    expect(deps.buildBaseline).not.toHaveBeenCalled();
  });

  it("records a failed state and builds nothing when no target is usable", async () => {
    deps.ensureSharedServices.mockResolvedValue([]);
    await rebuildBaseline("my-repo", deps);
    assert.deepEqual(registry.get("my-repo"), {
      status: "failed",
      error: "No MySQL root password known for the baseline's shared service",
    });
    expect(deps.buildBaseline).not.toHaveBeenCalled();
  });

  it("passes a notifyOwner that DMs the owner", async () => {
    await rebuildBaseline("my-repo", deps);
    const buildDeps = deps.buildBaseline.mock.calls[0][1];
    assert.ok(buildDeps);
    await buildDeps.notifyOwner("baseline broke");
    expect(deps.sendOwnerDm).toHaveBeenCalledWith("UOWNER", "baseline broke", {
      suppressUnfurls: true,
    });
  });
});

describe("startBootBaselineBuilds", () => {
  it("rebuilds each configured repo through the queue", async () => {
    const enqueue = vi.spyOn(queue, "enqueue");
    await startBootBaselineBuilds(deps);
    expect(enqueue).toHaveBeenCalledWith("my-repo", expect.any(Function));
    expect(deps.findRepoByName).toHaveBeenCalledWith("my-repo", ENABLED);
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });
});

describe("startSoftRestartBaselineBuilds", () => {
  it("keeps a clean ready baseline whose commit and config are unchanged", async () => {
    registry.set("my-repo", READY);
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.fetchedDefaultBranchCommit).toHaveBeenCalledWith(REPO);
    expect(deps.buildBaseline).not.toHaveBeenCalled();
    assert.deepEqual(registry.get("my-repo"), READY);
  });

  it("rebuilds a ready baseline when the fetched commit moved", async () => {
    registry.set("my-repo", READY);
    deps.fetchedDefaultBranchCommit.mockResolvedValue("def");
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a ready baseline when its config changed", async () => {
    registry.set("my-repo", READY);
    vi.mocked(baselineConfigFingerprint).mockReturnValue("other");
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a dirty ready baseline", async () => {
    registry.set("my-repo", READY);
    registry.markDirty("my-repo");
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });

  it("rebuilds when the fetched commit can't be read", async () => {
    registry.set("my-repo", READY);
    deps.fetchedDefaultBranchCommit.mockRejectedValue(new Error("no ref"));
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a repo whose config check throws and still checks the next repo", async () => {
    const other: RepositoryConfig = { ...REPO, name: "other-repo" };
    deps.getConfig.mockReturnValue(stub<Config>({ ...ENABLED, repositories: [REPO, other] }));
    registry.set("my-repo", READY);
    registry.set("other-repo", READY);
    vi.mocked(baselineConfigFingerprint).mockImplementationOnce(() => {
      throw new Error("bad config");
    });
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.fetchedDefaultBranchCommit).toHaveBeenCalledWith(other);
    assert.deepEqual(registry.get("other-repo"), READY);
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a failed baseline", async () => {
    registry.set("my-repo", { status: "failed", error: "x" });
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.fetchedDefaultBranchCommit).not.toHaveBeenCalled();
    expect(deps.buildBaseline).toHaveBeenCalledTimes(1);
  });

  it("leaves a repo whose build is already queued alone", async () => {
    const enqueue = vi.spyOn(queue, "enqueue");
    vi.spyOn(queue, "isQueued").mockReturnValue(true);
    await startSoftRestartBaselineBuilds(deps);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("leaves a baseline that is already building alone", async () => {
    registry.set("my-repo", { status: "building" });
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.loadResolvedTesterServices).not.toHaveBeenCalled();
    assert.equal(registry.isDirty("my-repo"), false);
  });

  it("marks a repo with active runs dirty instead of rebuilding it", async () => {
    deps.activeRunsForRepo.mockReturnValue(1);
    await startSoftRestartBaselineBuilds(deps);
    expect(deps.loadResolvedTesterServices).not.toHaveBeenCalled();
    assert.equal(registry.isDirty("my-repo"), true);
  });

  it("does not reject when reading the config throws", async () => {
    deps.getConfig.mockImplementation(() => {
      throw new Error("no config");
    });
    await assert.doesNotReject(startSoftRestartBaselineBuilds(deps));
  });
});

describe("onTesterRunEnd / onTesterRunStart", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    deps.getConfig.mockReturnValue(DISABLED);
  });

  it("arms no timer while runs are active", () => {
    deps.activeRunsForRepo.mockReturnValue(1);
    onTesterRunEnd("my-repo", baseline, deps);
    assert.equal(registry.hasIdleReset("my-repo"), false);
  });

  it("queues a rebuild of a dirty baseline after the idle delay", async () => {
    const enqueue = vi.spyOn(queue, "enqueue");
    registry.markDirty("my-repo");
    onTesterRunEnd("my-repo", baseline, deps);
    await vi.advanceTimersByTimeAsync(baseline.resetAfterIdleMinutes * 60_000 - 1);
    expect(enqueue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(enqueue).toHaveBeenCalledWith("my-repo", expect.any(Function));
    expect(deps.getConfig).toHaveBeenCalled();
  });

  it("does not rebuild a clean baseline", async () => {
    onTesterRunEnd("my-repo", baseline, deps);
    await vi.advanceTimersByTimeAsync(baseline.resetAfterIdleMinutes * 60_000);
    expect(deps.getConfig).not.toHaveBeenCalled();
  });

  it("does not rebuild when a run started while the reset waited in the queue", async () => {
    registry.markDirty("my-repo");
    onTesterRunEnd("my-repo", baseline, deps);
    deps.activeRunsForRepo.mockReturnValue(1);
    await vi.advanceTimersByTimeAsync(baseline.resetAfterIdleMinutes * 60_000);
    expect(deps.getConfig).not.toHaveBeenCalled();
  });

  it("cancels the idle timer when a run starts", async () => {
    registry.markDirty("my-repo");
    onTesterRunEnd("my-repo", baseline, deps);
    onTesterRunStart("my-repo", deps);
    assert.equal(registry.hasIdleReset("my-repo"), false);
    await vi.advanceTimersByTimeAsync(baseline.resetAfterIdleMinutes * 60_000);
    expect(deps.getConfig).not.toHaveBeenCalled();
  });
});

describe("isBaselineBuildInFlight", () => {
  it("reports whether the queue is running a build", () => {
    const isBusy = vi.spyOn(queue, "isBusy").mockReturnValue(true);
    assert.equal(isBaselineBuildInFlight(deps), true);
    isBusy.mockReturnValue(false);
    assert.equal(isBaselineBuildInFlight(deps), false);
  });
});

describe("invalidateBaselinesFor", () => {
  const MYSQL_RECREATED = {
    name: "mysql",
    container: "clack-svc-shared-mysql",
    slotIsolation: "mysql",
  } as const;
  const OTHER: RepositoryConfig = { ...REPO, name: "other-repo" };

  beforeEach(() => {
    deps.getConfig.mockReturnValue(stub<Config>({ ...ENABLED, repositories: [REPO, OTHER] }));
  });

  it("marks every ready baseline failed and dirty, and queues its rebuild", async () => {
    const enqueue = vi.spyOn(queue, "enqueue");
    registry.set("my-repo", READY);
    registry.set("other-repo", READY);
    invalidateBaselinesFor(MYSQL_RECREATED, deps);
    for (const name of ["my-repo", "other-repo"]) {
      assert.deepEqual(registry.get(name), {
        status: "failed",
        error: "Shared service mysql was recreated",
      });
      assert.equal(registry.isDirty(name), true);
      expect(enqueue).toHaveBeenCalledWith(name, expect.any(Function));
    }
    await Promise.all(enqueue.mock.results.map((result) => result.value));
    expect(deps.buildBaseline).toHaveBeenCalledTimes(2);
  });

  it("leaves building, failed and unbuilt baselines alone", () => {
    const enqueue = vi.spyOn(queue, "enqueue");
    registry.set("my-repo", { status: "building" });
    invalidateBaselinesFor(MYSQL_RECREATED, deps);
    assert.deepEqual(registry.get("my-repo"), { status: "building" });
    assert.equal(registry.get("other-repo"), undefined);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("queues no rebuild for a repo with active runs", () => {
    const enqueue = vi.spyOn(queue, "enqueue");
    registry.set("my-repo", READY);
    deps.activeRunsForRepo.mockReturnValue(1);
    invalidateBaselinesFor(MYSQL_RECREATED, deps);
    assert.equal(registry.get("my-repo")?.status, "failed");
    assert.equal(registry.isDirty("my-repo"), true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("ignores a recreated service that holds no baseline data", () => {
    registry.set("my-repo", READY);
    invalidateBaselinesFor(
      { name: "redis", container: "clack-svc-shared-redis-s1", slotIsolation: "redis" },
      deps,
    );
    assert.deepEqual(registry.get("my-repo"), READY);
  });
});
