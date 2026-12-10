import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveTesterRun } from "../tester/concurrency.js";
import type { Config, TesterConfig } from "../config.js";
import type { RunningChangeInfo } from "../changes/activeState.js";
import { stub } from "../testStubs.js";
import type { RepoServiceSpec } from "./config.js";
import type { RepoServiceStatus } from "./lifecycle.js";
import {
  prepareRepoServices,
  repoServicesMemoryMb,
  type PrepareRepoServicesDeps,
} from "./prepare.js";

function spec(name: string, memoryMb: number): RepoServiceSpec {
  return { name, image: `${name}:latest`, memoryMb, port: 27017 };
}

function runningChange(repo: string): RunningChangeInfo {
  return { repo, branch: "feat", status: "executing", ageMs: 0 };
}

function testerRun(repo: string, sessionId: string): ActiveTesterRun {
  return {
    sessionId,
    repo,
    branch: "feat",
    slot: 0,
    exclusiveRepo: false,
    startedAt: new Date(0),
  };
}

type Deps = {
  [K in keyof PrepareRepoServicesDeps]: ReturnType<typeof vi.fn<PrepareRepoServicesDeps[K]>>;
};

let deps: Deps;
let tester: TesterConfig;

beforeEach(() => {
  tester = stub<TesterConfig>({});
  deps = {
    loadRepoServices: vi.fn<PrepareRepoServicesDeps["loadRepoServices"]>(),
    ensureRepoServices: vi.fn<PrepareRepoServicesDeps["ensureRepoServices"]>(),
    resolveServiceAccess: vi.fn<PrepareRepoServicesDeps["resolveServiceAccess"]>(),
    getConfig: vi.fn<PrepareRepoServicesDeps["getConfig"]>(),
    snapshotRunningChanges: vi.fn<PrepareRepoServicesDeps["snapshotRunningChanges"]>(),
    getActiveTesterRuns: vi.fn<PrepareRepoServicesDeps["getActiveTesterRuns"]>(),
  };
  deps.getConfig.mockReturnValue(stub<Config>({ tester }));
  deps.resolveServiceAccess.mockReturnValue("loopback");
  deps.snapshotRunningChanges.mockReturnValue({ active: 0, changes: [] });
  deps.getActiveTesterRuns.mockReturnValue([]);
});

async function captureIsRepoIdle(): Promise<() => boolean> {
  deps.loadRepoServices.mockReturnValue({ ok: true, services: [spec("mongo", 512)] });
  deps.ensureRepoServices.mockResolvedValue([]);
  await prepareRepoServices("acme", "own-session", deps);
  return deps.ensureRepoServices.mock.calls[0][0].isRepoIdle;
}

describe("prepareRepoServices", () => {
  it("returns null without ensuring when the repository declares no services", async () => {
    deps.loadRepoServices.mockReturnValue({ ok: true, services: null });
    await expect(prepareRepoServices("acme", "own-session", deps)).resolves.toBeNull();
    expect(deps.loadRepoServices).toHaveBeenCalledWith("acme");
    expect(deps.ensureRepoServices).not.toHaveBeenCalled();
  });

  it("returns a single unavailable services.json status for an invalid file", async () => {
    deps.loadRepoServices.mockReturnValue({ ok: false, error: "services.0.port: required" });
    await expect(prepareRepoServices("acme", "own-session", deps)).resolves.toEqual([
      { name: "services.json", image: "", ready: false, reason: "services.0.port: required" },
    ]);
    expect(deps.ensureRepoServices).not.toHaveBeenCalled();
  });

  it("ensures the declared services and returns their statuses", async () => {
    const services = [spec("mongo", 512)];
    const statuses: RepoServiceStatus[] = [
      { name: "mongo", image: "mongo:latest", ready: true, host: "h", port: 1, runEnv: {} },
    ];
    deps.loadRepoServices.mockReturnValue({ ok: true, services });
    deps.ensureRepoServices.mockResolvedValue(statuses);

    await expect(prepareRepoServices("acme", "own-session", deps)).resolves.toBe(statuses);
    expect(deps.resolveServiceAccess).toHaveBeenCalledWith(tester);
    expect(deps.ensureRepoServices).toHaveBeenCalledWith({
      repoName: "acme",
      services,
      tester,
      access: "loopback",
      isRepoIdle: expect.any(Function),
    });
  });

  it("is not idle while a change of the same repository runs", async () => {
    const isRepoIdle = await captureIsRepoIdle();
    deps.snapshotRunningChanges.mockReturnValue({ active: 1, changes: [runningChange("acme")] });
    expect(isRepoIdle()).toBe(false);
  });

  it("is idle when only another repository's change runs", async () => {
    const isRepoIdle = await captureIsRepoIdle();
    deps.snapshotRunningChanges.mockReturnValue({ active: 1, changes: [runningChange("other")] });
    expect(isRepoIdle()).toBe(true);
  });

  it("is not idle while another tester run of the repository is active", async () => {
    const isRepoIdle = await captureIsRepoIdle();
    deps.getActiveTesterRuns.mockReturnValue([testerRun("acme", "other-session")]);
    expect(isRepoIdle()).toBe(false);
  });

  it("is idle when the repository's only tester run is its own", async () => {
    const isRepoIdle = await captureIsRepoIdle();
    deps.getActiveTesterRuns.mockReturnValue([testerRun("acme", "own-session")]);
    expect(isRepoIdle()).toBe(true);
  });
});

describe("repoServicesMemoryMb", () => {
  it("sums the declared memory", () => {
    deps.loadRepoServices.mockReturnValue({
      ok: true,
      services: [spec("mongo", 512), spec("redis", 256)],
    });
    expect(repoServicesMemoryMb("acme", deps)).toBe(768);
  });

  it("is 0 when the repository declares no services", () => {
    deps.loadRepoServices.mockReturnValue({ ok: true, services: null });
    expect(repoServicesMemoryMb("acme", deps)).toBe(0);
  });

  it("is 0 when the file is invalid", () => {
    deps.loadRepoServices.mockReturnValue({ ok: false, error: "bad" });
    expect(repoServicesMemoryMb("acme", deps)).toBe(0);
  });
});
