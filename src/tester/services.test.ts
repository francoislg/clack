import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
  assertServiceGuards,
  ensureServices,
  stopServices,
  removeOrphanedServices,
  serviceContainerName,
  TesterServiceError,
} from "./services.js";
import type { SharedTesterServiceSpec, TesterServiceSpec } from "./servicesConfig.js";
import type { TesterConfig } from "../config.js";
import { logger } from "../logger.js";
import { depsWith, expectServiceError, fakeDocker } from "./testDocker.js";

vi.mock("../logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const MYSQL: TesterServiceSpec = {
  name: "mysql",
  image: "mysql:8",
  memoryMb: 384,
  port: 3306,
  env: { MYSQL_ROOT_PASSWORD: "root" },
  args: ["--performance-schema=OFF"],
  tmpfs: ["/var/lib/mysql"],
};
const REDIS: TesterServiceSpec = { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 };

const TESTER: TesterConfig = {
  enabled: true,
  sidecarUrl: "http://clack-playwright:8931/mcp",
  recordingsDir: "/recordings",
  dockerProxyUrl: "http://proxy:2375",
  servicesBudgetMb: 512,
  serviceImageAllowlist: ["mysql:8", "redis:7"],
};

describe("serviceContainerName", () => {
  it("derives the namespaced container name", () => {
    assert.equal(serviceContainerName("repo", "mysql"), "clack-svc-repo-mysql");
  });
});

describe("assertServiceGuards", () => {
  const SHARED_REDIS: SharedTesterServiceSpec = { ...REDIS, slotIsolation: "redis" };

  it("counts a redis-isolated shared service once per slot", () => {
    const tester: TesterConfig = { ...TESTER, maxConcurrent: 3, servicesBudgetMb: 400 };
    assert.throws(
      () => assertServiceGuards([MYSQL], [SHARED_REDIS], tester),
      (err: Error) =>
        err instanceof TesterServiceError &&
        err.kind === "budget_exceeded" &&
        /576 MB \(run \+ shared \+ repo services\)/.test(err.message),
    );
    assert.doesNotThrow(() =>
      assertServiceGuards([MYSQL], [SHARED_REDIS], { ...tester, servicesBudgetMb: 576 }),
    );
  });

  it("counts the repo services' declared memory in the budget", () => {
    const tester: TesterConfig = { ...TESTER, servicesBudgetMb: 1024 };
    assert.throws(
      () => assertServiceGuards([{ ...MYSQL, memoryMb: 768 }], [], tester, 512),
      (err: Error) =>
        err instanceof TesterServiceError &&
        err.kind === "budget_exceeded" &&
        /1280 MB \(run \+ shared \+ repo services\)/.test(err.message),
    );
  });

  it("counts a shared service without redis isolation once", () => {
    const tester: TesterConfig = { ...TESTER, maxConcurrent: 3, servicesBudgetMb: 448 };
    assert.doesNotThrow(() => assertServiceGuards([MYSQL], [REDIS], tester));
  });

  it("rejects a shared image outside the allowlist", () => {
    assert.throws(
      () => assertServiceGuards([], [{ ...REDIS, image: "evil:latest" }], TESTER),
      (err: Error) =>
        err instanceof TesterServiceError &&
        err.kind === "image_not_allowlisted" &&
        /evil:latest/.test(err.message),
    );
  });
});

describe("ensureServices", () => {
  it("cold-starts declared services: pull, create with caps, start, probe", async () => {
    const docker = fakeDocker();
    const deps = depsWith(docker);
    const started = await ensureServices({
      repoName: "repo",
      services: [MYSQL, REDIS],
      tester: TESTER,
      deps,
    });

    assert.deepEqual(
      started.map((s) => ({
        name: s.name,
        host: s.host,
        port: s.port,
        tmpfs: s.tmpfs,
        kind: s.kind,
      })),
      [
        { name: "mysql", host: "clack-svc-repo-mysql", port: 3306, tmpfs: true, kind: "run" },
        { name: "redis", host: "clack-svc-repo-redis", port: 6379, tmpfs: false, kind: "run" },
      ],
    );
    assert.ok(docker.calls.some((c) => c.startsWith("POST /images/create?fromImage=mysql")));
    const mysqlCreate = docker.created.find((c) => c.name === "clack-svc-repo-mysql");
    expect(mysqlCreate?.body).toMatchObject({
      Image: "mysql:8",
      Env: ["MYSQL_ROOT_PASSWORD=root"],
      Cmd: ["--performance-schema=OFF"],
      HostConfig: {
        Memory: 384 * 1024 * 1024,
        MemorySwap: 384 * 1024 * 1024,
        NetworkMode: "clack-svc",
        Tmpfs: { "/var/lib/mysql": "" },
        SecurityOpt: ["no-new-privileges"],
      },
    });
    assert.deepEqual(mysqlCreate?.body.Labels, { "clack.repo": "repo" });
    expect(deps.probeTcp).toHaveBeenCalledWith("clack-svc-repo-mysql", 3306, expect.any(Number));
  });

  it("skips the pull when the image is already local", async () => {
    const docker = fakeDocker({ images: ["mysql:8", "redis:7"] });
    await ensureServices({
      repoName: "repo",
      services: [MYSQL],
      tester: TESTER,
      deps: depsWith(docker),
    });
    assert.ok(!docker.calls.some((c) => c.startsWith("POST /images/create")));
  });

  it("removes stale namespace containers before creating fresh ones", async () => {
    const docker = fakeDocker({ existing: ["clack-svc-repo-mysql"], images: ["mysql:8"] });
    await ensureServices({
      repoName: "repo",
      services: [MYSQL],
      tester: TESTER,
      deps: depsWith(docker),
    });
    assert.equal(docker.removed[0], "clack-svc-repo-mysql");
    assert.ok(docker.created.some((c) => c.name === "clack-svc-repo-mysql"));
  });

  it("leaves a repo-service container under the run prefix in place", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-acme-db", "clack-svc-repo-web"],
      labels: { "clack-svc-repo-acme-db": { "clack.repo-service": "true" } },
      images: ["mysql:8"],
    });
    await ensureServices({
      repoName: "repo",
      services: [MYSQL],
      tester: TESTER,
      deps: depsWith(docker),
    });
    assert.deepEqual(docker.removed, ["clack-svc-repo-web"]);
    assert.ok(docker.containers.has("clack-svc-repo-acme-db"));
  });

  it("leaves another repo's labelled container under the run prefix in place", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-app-web-db", "clack-svc-app-db"],
      labels: { "clack-svc-app-web-db": { "clack.repo": "app-web" } },
      images: ["mysql:8"],
    });
    await ensureServices({
      repoName: "app",
      services: [MYSQL],
      tester: TESTER,
      deps: depsWith(docker),
    });
    assert.ok(docker.removed.includes("clack-svc-app-db"));
    assert.ok(!docker.removed.includes("clack-svc-app-web-db"));
    assert.ok(docker.containers.has("clack-svc-app-web-db"));
  });

  it("never touches containers outside the run's namespace", async () => {
    const docker = fakeDocker({
      existing: ["clack", "clack-playwright", "clack-svc-other-repo-mysql"],
      images: ["mysql:8"],
    });
    await ensureServices({
      repoName: "repo",
      services: [MYSQL],
      tester: TESTER,
      deps: depsWith(docker),
    });
    assert.deepEqual(docker.removed, []);
  });

  it("returns [] without touching the proxy when no services are declared", async () => {
    const docker = fakeDocker();
    const started = await ensureServices({
      repoName: "repo",
      services: [],
      tester: { enabled: true },
      deps: depsWith(docker),
    });
    assert.deepEqual(started, []);
    assert.deepEqual(docker.calls, []);
  });

  it("fails with launcher_missing when dockerProxyUrl is not configured", async () => {
    const err = await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [MYSQL],
        tester: { ...TESTER, dockerProxyUrl: undefined },
        deps: depsWith(fakeDocker()),
      }),
      "launcher_missing",
    );
    assert.equal(err.kind, "launcher_missing");
  });

  it("fails with launcher_unreachable when fetch rejects", async () => {
    const deps = depsWith(fakeDocker(), {
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const err = await expectServiceError(
      ensureServices({ repoName: "repo", services: [MYSQL], tester: TESTER, deps }),
      "launcher_unreachable",
    );
    assert.match(err.message, /http:\/\/proxy:2375/);
  });

  it("fails with image_not_allowlisted before any docker call", async () => {
    const docker = fakeDocker();
    const err = await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [{ ...MYSQL, image: "evil:latest" }],
        tester: TESTER,
        deps: depsWith(docker),
      }),
      "image_not_allowlisted",
    );
    assert.match(err.message, /evil:latest/);
    assert.deepEqual(docker.calls, []);
  });

  it("fails with budget_exceeded when declared memory exceeds the budget", async () => {
    const docker = fakeDocker();
    const err = await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [MYSQL, REDIS],
        tester: { ...TESTER, servicesBudgetMb: 100 },
        deps: depsWith(docker),
      }),
      "budget_exceeded",
    );
    assert.match(err.message, /448 MB/);
    assert.deepEqual(docker.calls, []);
  });

  it("checks shared services in the guards before any docker call", async () => {
    const docker = fakeDocker();
    await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [MYSQL],
        sharedServices: [{ ...REDIS, image: "evil:latest" }],
        tester: TESTER,
        deps: depsWith(docker),
      }),
      "image_not_allowlisted",
    );
    assert.deepEqual(docker.calls, []);
  });

  it("tears down everything provisioned when a later service fails to create", async () => {
    const docker = fakeDocker({ failCreateFor: "clack-svc-repo-redis" });
    await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [MYSQL, REDIS],
        tester: TESTER,
        deps: depsWith(docker),
      }),
      "provision_failed",
    );
    assert.ok(docker.removed.includes("clack-svc-repo-mysql"));
    assert.equal(docker.containers.size, 0);
  });

  it("fails with provision_failed when the image pull fails", async () => {
    const docker = fakeDocker({ failPullFor: "mysql:8" });
    const err = await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [MYSQL],
        tester: TESTER,
        deps: depsWith(docker),
      }),
      "provision_failed",
    );
    assert.match(err.message, /Failed to pull image mysql:8/);
    assert.equal(docker.containers.size, 0);
  });

  it("fails with provision_failed when the image inspect errors with a non-404", async () => {
    const docker = fakeDocker({ failInspectFor: "mysql:8" });
    const err = await expectServiceError(
      ensureServices({
        repoName: "repo",
        services: [MYSQL],
        tester: TESTER,
        deps: depsWith(docker),
      }),
      "provision_failed",
    );
    assert.match(err.message, /Failed to inspect image mysql:8/);
  });

  it("fails with provision_failed on a malformed container-list payload", async () => {
    const deps = depsWith(fakeDocker(), {
      fetch: async () => new Response(JSON.stringify({ not: "an array" }), { status: 200 }),
    });
    const err = await expectServiceError(
      ensureServices({ repoName: "repo", services: [MYSQL], tester: TESTER, deps }),
      "provision_failed",
    );
    assert.match(err.message, /Unexpected container-list payload/);
  });

  it("normalizes a trailing slash in the proxy URL", async () => {
    const docker = fakeDocker();
    await ensureServices({
      repoName: "repo",
      services: [MYSQL],
      tester: { ...TESTER, dockerProxyUrl: "http://proxy:2375/" },
      deps: depsWith(docker),
    });
    assert.ok(docker.calls.every((call) => !call.includes("//containers")));
    assert.ok(docker.created.some((c) => c.name === "clack-svc-repo-mysql"));
  });

  it("fails with readiness_timeout and tears down when a service never accepts TCP", async () => {
    const docker = fakeDocker();
    const sleep = vi.fn(async () => {});
    const deps = depsWith(docker, { probeTcp: vi.fn(async () => false), sleep });
    await expectServiceError(
      ensureServices({ repoName: "repo", services: [MYSQL], tester: TESTER, deps }),
      "readiness_timeout",
    );
    assert.equal(sleep.mock.calls.length, 60);
    assert.ok(docker.removed.includes("clack-svc-repo-mysql"));
  });
});

describe("stopServices", () => {
  it("removes every container in the run's namespace and nothing else", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-mysql", "clack-svc-repo-redis", "clack", "clack-playwright"],
    });
    await stopServices("repo", TESTER, depsWith(docker));
    assert.deepEqual(docker.removed.sort(), ["clack-svc-repo-mysql", "clack-svc-repo-redis"]);
  });

  it("never removes a shared container, even when the list returns one", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-mysql", "clack-svc-shared-mysql", "clack-svc-shared-redis-s1"],
    });
    await stopServices("repo", TESTER, depsWith(docker));
    assert.deepEqual(docker.removed, ["clack-svc-repo-mysql"]);
  });

  it("continues past a failing removal and never throws", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-mysql", "clack-svc-repo-redis"],
      failRemoveFor: "clack-svc-repo-mysql",
    });
    await stopServices("repo", TESTER, depsWith(docker));
    assert.ok(docker.removed.includes("clack-svc-repo-redis"));
  });

  it("is a no-op without a proxy url", async () => {
    const docker = fakeDocker({ existing: ["clack-svc-repo-mysql"] });
    await stopServices("repo", { enabled: true }, depsWith(docker));
    assert.deepEqual(docker.calls, []);
  });

  it("swallows a list failure (proxy down at teardown)", async () => {
    const deps = depsWith(fakeDocker(), {
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await assert.doesNotReject(stopServices("repo", TESTER, deps));
  });
});

describe("removeOrphanedServices", () => {
  /** A sweep timeout that never elapses, so the sweep itself decides the outcome. */
  const pendingSleep = () => vi.fn((_ms: number) => new Promise<void>(() => {}));
  const REPOS = ["repo", "other"];

  it("removes every configured repo's service containers and logs each one", async () => {
    const docker = fakeDocker({
      existing: [
        "clack-svc-repo-mysql",
        "clack-svc-other-redis",
        "clack-svc-launcher",
        "clack-svc-unconfigured-mysql",
        "clack",
        "clack-playwright",
      ],
    });
    await removeOrphanedServices(TESTER, REPOS, depsWith(docker, { sleep: pendingSleep() }));
    assert.deepEqual(docker.removed.sort(), ["clack-svc-other-redis", "clack-svc-repo-mysql"]);
    expect(logger.info).toHaveBeenCalledWith(
      "Tester services: removed orphaned container clack-svc-repo-mysql",
    );
    expect(logger.info).toHaveBeenCalledWith(
      "Tester services: removed orphaned container clack-svc-other-redis",
    );
    expect(logger.info).toHaveBeenCalledTimes(2);
  });

  it("leaves repo-service containers in place", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-acme-db", "clack-svc-repo-web"],
      labels: { "clack-svc-repo-acme-db": { "clack.repo-service": "true" } },
    });
    await removeOrphanedServices(TESTER, ["repo"], depsWith(docker, { sleep: pendingSleep() }));
    assert.deepEqual(docker.removed, ["clack-svc-repo-web"]);
  });

  it("leaves another repo's labelled container under a configured repo's prefix", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-app-web-db", "clack-svc-app-db"],
      labels: { "clack-svc-app-web-db": { "clack.repo": "app-web" } },
    });
    await removeOrphanedServices(TESTER, ["app"], depsWith(docker, { sleep: pendingSleep() }));
    assert.deepEqual(docker.removed, ["clack-svc-app-db"]);
  });

  it("removes shared service containers before the per-repo ones", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-mysql", "clack-svc-shared-mysql", "clack-svc-shared-redis-s2"],
    });
    await removeOrphanedServices(TESTER, REPOS, depsWith(docker, { sleep: pendingSleep() }));
    assert.deepEqual(docker.removed, [
      "clack-svc-shared-mysql",
      "clack-svc-shared-redis-s2",
      "clack-svc-repo-mysql",
    ]);
  });

  it("logs a failed removal and still removes the next container", async () => {
    const docker = fakeDocker({
      existing: ["clack-svc-repo-mysql", "clack-svc-repo-redis"],
      failRemoveFor: "clack-svc-repo-mysql",
    });
    await removeOrphanedServices(TESTER, REPOS, depsWith(docker, { sleep: pendingSleep() }));
    assert.deepEqual(docker.removed, ["clack-svc-repo-redis"]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("clack-svc-repo-mysql"));
  });

  it("logs a list failure and attempts no removal", async () => {
    const fetch = vi.fn(async (_input: string, _init?: RequestInit): Promise<Response> => {
      throw new Error("ECONNREFUSED");
    });
    await removeOrphanedServices(
      TESTER,
      REPOS,
      depsWith(fakeDocker(), { fetch, sleep: pendingSleep() }),
    );
    // One list for the shared namespace, then one per repo.
    expect(fetch).toHaveBeenCalledTimes(REPOS.length + 1);
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "GET"]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("could not list"));
  });

  it.each<[string, TesterConfig | undefined]>([
    ["disabled", { ...TESTER, enabled: false }],
    ["undefined", undefined],
    ["missing dockerProxyUrl", { ...TESTER, dockerProxyUrl: undefined }],
  ])("makes no request when the tester is %s", async (_label, tester) => {
    const docker = fakeDocker({ existing: ["clack-svc-repo-mysql"] });
    await removeOrphanedServices(tester, REPOS, depsWith(docker));
    expect(docker.fetch).not.toHaveBeenCalled();
  });

  it("abandons a sweep that does not finish within the timeout", async () => {
    const fetch = vi.fn(
      (_input: string, _init?: RequestInit): Promise<Response> => new Promise(() => {}),
    );
    const sleep = vi.fn(async (_ms: number) => {});
    await removeOrphanedServices(TESTER, REPOS, depsWith(fakeDocker(), { fetch, sleep }));
    expect(sleep).toHaveBeenCalledWith(10_000);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("did not finish"));
  });

  it("aborts the in-flight request on timeout", async () => {
    const fetch = vi.fn(
      (_input: string, _init?: RequestInit): Promise<Response> => new Promise(() => {}),
    );
    const sleep = vi.fn(async (_ms: number) => {});
    await removeOrphanedServices(TESTER, REPOS, depsWith(fakeDocker(), { fetch, sleep }));
    const signal = fetch.mock.calls[0][1]?.signal;
    assert.ok(signal);
    assert.equal(signal.aborted, true);
  });

  it("logs no removal failure for a request aborted after the timeout", async () => {
    vi.mocked(logger.warn).mockClear();
    const docker = fakeDocker({ existing: ["clack-svc-repo-mysql"] });
    let releaseSleep = (): void => {};
    const sleep = vi.fn(
      (_ms: number) =>
        new Promise<void>((resolve) => {
          releaseSleep = resolve;
        }),
    );
    const fetch = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      if (init?.method === "DELETE") {
        releaseSleep();
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return docker.fetch(input, init);
    });
    await removeOrphanedServices(TESTER, REPOS, depsWith(docker, { fetch, sleep }));
    await setImmediate();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("did not finish"));
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining("failed to remove"));
  });

  it("removes nothing when the list returns after the timeout", async () => {
    const docker = fakeDocker({ existing: ["clack-svc-repo-mysql"] });
    let releaseList = (): void => {};
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const fetch = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      await listGate;
      return docker.fetch(input, init);
    });
    const sleep = vi.fn(async (_ms: number) => {});
    await removeOrphanedServices(TESTER, REPOS, depsWith(docker, { fetch, sleep }));
    releaseList();
    await setImmediate();
    assert.deepEqual(docker.removed, []);
  });
});
