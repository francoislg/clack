import { describe, it, expect, vi } from "vitest";
import type { TesterConfig } from "../config.js";
import { logger } from "../logger.js";
import { depsWith, fakeDocker } from "../tester/testDocker.js";
import type { RepoServiceSpec } from "./config.js";
import { ensureRepoServices, repoServiceContainerName } from "./lifecycle.js";

vi.mock("../logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const POSTGRES: RepoServiceSpec = {
  name: "postgres",
  image: "postgres:16",
  memoryMb: 256,
  port: 5432,
  env: { POSTGRES_PASSWORD: "pw" },
  runEnv: { DATABASE_URL: "postgres://{host}:{port}/app" },
};
const REDIS: RepoServiceSpec = { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 };

const TESTER: TesterConfig = {
  enabled: true,
  sidecarUrl: "http://clack-playwright:8931/mcp",
  recordingsDir: "/recordings",
  dockerProxyUrl: "http://proxy:2375",
  servicesBudgetMb: 512,
  serviceImageAllowlist: ["postgres:16", "redis:7"],
};

const PG_NAME = repoServiceContainerName("app", "postgres");
const REDIS_NAME = repoServiceContainerName("app", "redis");

const callsStartingWith = (calls: string[], prefix: string) =>
  calls.filter((call) => call.startsWith(prefix));

async function fingerprintOf(spec: RepoServiceSpec, access: "network" | "loopback") {
  const docker = fakeDocker();
  await ensureRepoServices({
    repoName: "fp",
    services: [spec],
    tester: TESTER,
    access,
    isRepoIdle: () => true,
    deps: depsWith(docker),
  });
  return docker.created[0]?.body.Labels?.["clack.settings"] ?? "";
}

describe("ensureRepoServices", () => {
  it("reports every service unavailable when the proxy URL is not configured", async () => {
    const docker = fakeDocker();
    const result = await ensureRepoServices({
      repoName: "app",
      services: [POSTGRES, REDIS],
      tester: { ...TESTER, dockerProxyUrl: undefined },
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    const reason = "tester.dockerProxyUrl is not configured";
    expect(result).toEqual([
      { name: "postgres", image: "postgres:16", ready: false, reason },
      { name: "redis", image: "redis:7", ready: false, reason },
    ]);
    expect(docker.fetch).not.toHaveBeenCalled();
  });

  it("reports every service unavailable when the memory budget is exceeded", async () => {
    const docker = fakeDocker();
    const result = await ensureRepoServices({
      repoName: "app",
      services: [POSTGRES, REDIS],
      tester: { ...TESTER, servicesBudgetMb: 300 },
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    const reason = "Repo services need 320 MB but tester.servicesBudgetMb is 300";
    expect(result.map((s) => (s.ready ? null : s.reason))).toEqual([reason, reason]);
    expect(docker.fetch).not.toHaveBeenCalled();
  });

  it("skips a service whose image is not allowlisted and ensures the others", async () => {
    const docker = fakeDocker();
    const result = await ensureRepoServices({
      repoName: "app",
      services: [{ ...POSTGRES, image: "evil:1" }, REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(result[0]).toEqual({
      name: "postgres",
      image: "evil:1",
      ready: false,
      reason: "Image 'evil:1' is not in tester.serviceImageAllowlist",
    });
    expect(result[1]).toMatchObject({ name: "redis", ready: true, host: REDIS_NAME, port: 6379 });
    expect(docker.created.map((c) => c.name)).toEqual([REDIS_NAME]);
  });

  it("cold-creates a loopback service bound to 127.0.0.1 and returns the inspected port", async () => {
    const docker = fakeDocker();
    const deps = depsWith(docker);
    const result = await ensureRepoServices({
      repoName: "app",
      services: [POSTGRES],
      tester: TESTER,
      access: "loopback",
      isRepoIdle: () => true,
      deps,
    });
    const [create] = docker.created;
    expect(create?.name).toBe(PG_NAME);
    expect(create?.body).toMatchObject({
      Image: "postgres:16",
      Labels: {
        "clack.repo-service": "true",
        "clack.repo": "app",
        "clack.settings": expect.any(String),
      },
      ExposedPorts: { "5432/tcp": {} },
      HostConfig: {
        RestartPolicy: { Name: "unless-stopped" },
        PortBindings: { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "" }] },
      },
    });
    expect(result).toEqual([
      {
        name: "postgres",
        image: "postgres:16",
        ready: true,
        host: "127.0.0.1",
        port: 49153,
        runEnv: { DATABASE_URL: "postgres://{host}:{port}/app" },
      },
    ]);
    expect(deps.probeTcp).toHaveBeenCalledWith("127.0.0.1", 49153, 1000);
  });

  it("cold-creates a network service reached by container name", async () => {
    const docker = fakeDocker();
    const result = await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    const [create] = docker.created;
    expect(create?.body.ExposedPorts).toBeUndefined();
    expect(create?.body.HostConfig.PortBindings).toBeUndefined();
    expect(result).toEqual([
      { name: "redis", image: "redis:7", ready: true, host: REDIS_NAME, port: 6379, runEnv: {} },
    ]);
    expect(callsStartingWith(docker.calls, `GET /containers/${REDIS_NAME}/json`)).toHaveLength(0);
  });

  it("reuses a running container whose fingerprint matches", async () => {
    const fingerprint = await fingerprintOf(REDIS, "network");
    const docker = fakeDocker({
      existing: [REDIS_NAME],
      labels: {
        [REDIS_NAME]: {
          "clack.repo-service": "true",
          "clack.repo": "app",
          "clack.settings": fingerprint,
        },
      },
    });
    const result = await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(result[0]).toMatchObject({ ready: true, host: REDIS_NAME });
    expect(docker.created).toHaveLength(0);
    expect(callsStartingWith(docker.calls, `POST /containers/${REDIS_NAME}/start`)).toHaveLength(0);
  });

  it("starts a stopped container whose fingerprint matches", async () => {
    const fingerprint = await fingerprintOf(REDIS, "network");
    const docker = fakeDocker({
      existing: [REDIS_NAME],
      stopped: [REDIS_NAME],
      labels: {
        [REDIS_NAME]: {
          "clack.repo-service": "true",
          "clack.repo": "app",
          "clack.settings": fingerprint,
        },
      },
    });
    const result = await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(result[0]).toMatchObject({ ready: true });
    expect(callsStartingWith(docker.calls, `POST /containers/${REDIS_NAME}/start`)).toHaveLength(1);
    expect(docker.created).toHaveLength(0);
  });

  it("recreates a container whose fingerprint changed when the repo is idle", async () => {
    const docker = fakeDocker({
      existing: [REDIS_NAME],
      labels: {
        [REDIS_NAME]: {
          "clack.repo-service": "true",
          "clack.repo": "app",
          "clack.settings": "old",
        },
      },
    });
    await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(docker.calls).toContain(`DELETE /containers/${REDIS_NAME}?force=1&v=1`);
    expect(docker.removed).toEqual([REDIS_NAME]);
    expect(docker.created.map((c) => c.name)).toEqual([REDIS_NAME]);
  });

  it("keeps a container whose fingerprint changed while a run is live", async () => {
    const docker = fakeDocker({
      existing: [REDIS_NAME],
      labels: {
        [REDIS_NAME]: {
          "clack.repo-service": "true",
          "clack.repo": "app",
          "clack.settings": "old",
        },
      },
    });
    const result = await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => false,
      deps: depsWith(docker),
    });
    expect(result[0]).toMatchObject({ ready: true });
    expect(docker.removed).toHaveLength(0);
    expect(docker.created).toHaveLength(0);
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(expect.stringContaining(REDIS_NAME));
  });

  it("removes an undeclared repo service container and ignores a label-less one", async () => {
    const stale = repoServiceContainerName("app", "mongo");
    const foreign = repoServiceContainerName("app", "other");
    const docker = fakeDocker({
      existing: [stale, foreign],
      labels: { [stale]: { "clack.repo-service": "true", "clack.repo": "app" } },
    });
    await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(docker.calls).toContain(`DELETE /containers/${stale}?force=1&v=1`);
    expect(docker.removed).toEqual([stale]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining(stale));
  });

  it("leaves a repo service container labelled as another repository's untouched", async () => {
    const other = repoServiceContainerName("app-web", "db");
    const docker = fakeDocker({
      existing: [other],
      labels: { [other]: { "clack.repo-service": "true", "clack.repo": "app-web" } },
    });
    await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(other).toBe("clack-svc-repo-app-web-db");
    expect(docker.removed).not.toContain(other);
    expect(docker.containers.has(other)).toBe(true);
  });

  it("reports every allowed service unavailable when the container list fails", async () => {
    const docker = fakeDocker();
    docker.fetch.mockRejectedValueOnce(new Error("ECONNRESET"));
    const result = await ensureRepoServices({
      repoName: "app",
      services: [POSTGRES, REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(result).toEqual([
      expect.objectContaining({ name: "postgres", ready: false }),
      expect.objectContaining({ name: "redis", ready: false }),
    ]);
    for (const status of result) {
      expect(status.ready === false && status.reason).toContain("ECONNRESET");
    }
    expect(docker.created).toHaveLength(0);
  });

  it("names the fixed host port when the start fails", async () => {
    const docker = fakeDocker({ failStartFor: PG_NAME });
    const result = await ensureRepoServices({
      repoName: "app",
      services: [{ ...POSTGRES, hostPort: 15432 }],
      tester: TESTER,
      access: "loopback",
      isRepoIdle: () => true,
      deps: depsWith(docker),
    });
    expect(result[0]).toMatchObject({ ready: false });
    expect(result[0]?.ready === false && result[0].reason).toMatch(
      /^Failed to start .*: HTTP 500 — .*\(host port 15432 may be in use\)$/,
    );
    expect(docker.created[0]?.body.HostConfig.PortBindings).toEqual({
      "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "15432" }],
    });
  });

  it("reports a service that never accepts TCP connections as unavailable", async () => {
    const docker = fakeDocker();
    const deps = depsWith(docker, { probeTcp: vi.fn(async () => false) });
    const result = await ensureRepoServices({
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network",
      isRepoIdle: () => true,
      deps,
    });
    expect(result[0]).toEqual({
      name: "redis",
      image: "redis:7",
      ready: false,
      reason: `Service ${REDIS_NAME} (${REDIS_NAME}:6379) did not accept TCP connections within 60s`,
    });
    expect(deps.probeTcp).toHaveBeenCalledTimes(60);
    expect(deps.sleep).toHaveBeenCalledWith(1000);
  });

  it("serializes concurrent calls for the same repository", async () => {
    const docker = fakeDocker();
    const opts = {
      repoName: "app",
      services: [REDIS],
      tester: TESTER,
      access: "network" as const,
      isRepoIdle: () => true,
      deps: depsWith(docker),
    };
    const [first, second] = await Promise.all([ensureRepoServices(opts), ensureRepoServices(opts)]);
    expect(first[0]).toMatchObject({ ready: true });
    expect(second[0]).toMatchObject({ ready: true });
    expect(docker.created).toHaveLength(1);
  });
});
