import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  ensureSharedServices,
  settingsFingerprint,
  sharedContainerName,
  sharedInstancesFor,
  uniqueSharedSpecs,
} from "./sharedServices.js";
import type { SharedTesterServiceSpec } from "./servicesConfig.js";
import type { TesterConfig } from "../config.js";
import { logger } from "../logger.js";
import { depsWith, expectServiceError, fakeDocker } from "./testDocker.js";

vi.mock("../logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const TESTER: TesterConfig = {
  enabled: true,
  dockerProxyUrl: "http://proxy:2375",
  servicesBudgetMb: 2048,
  serviceImageAllowlist: ["mysql:8", "redis:7", "postgres:16"],
  maxConcurrent: 2,
};

function mysqlSpec(name: string): SharedTesterServiceSpec {
  return { name, image: "mysql:8", memoryMb: 384, port: 3306, slotIsolation: "mysql" };
}
function plainSpec(name: string): SharedTesterServiceSpec {
  return { name, image: "postgres:16", memoryMb: 256, port: 5432, env: { A: "1" } };
}
const REDIS: SharedTesterServiceSpec = {
  name: "redis",
  image: "redis:7",
  memoryMb: 64,
  port: 6379,
  slotIsolation: "redis",
};

describe("sharedContainerName", () => {
  it("names unslotted and slotted containers", () => {
    assert.equal(sharedContainerName("mysql"), "clack-svc-shared-mysql");
    assert.equal(sharedContainerName("redis", 2), "clack-svc-shared-redis-s2");
  });
});

describe("settingsFingerprint", () => {
  it("is stable across key order", () => {
    const a: SharedTesterServiceSpec = {
      name: "pg",
      image: "postgres:16",
      memoryMb: 256,
      port: 5432,
      env: { A: "1", B: "2" },
    };
    const b: SharedTesterServiceSpec = {
      env: { B: "2", A: "1" },
      port: 5432,
      memoryMb: 256,
      image: "postgres:16",
      name: "pg",
    };
    assert.equal(settingsFingerprint(a), settingsFingerprint(b));
    assert.match(settingsFingerprint(a), /^[0-9a-f]{64}$/);
  });

  it("changes when a field changes", () => {
    const base = plainSpec("pg");
    assert.notEqual(settingsFingerprint(base), settingsFingerprint({ ...base, memoryMb: 512 }));
    assert.notEqual(
      settingsFingerprint({ ...base, args: ["a", "b"] }),
      settingsFingerprint({ ...base, args: ["b", "a"] }),
    );
  });
});

describe("sharedInstancesFor", () => {
  it("yields one instance per slot for redis isolation and one otherwise", () => {
    const mysql = mysqlSpec("mysql");
    assert.deepEqual(sharedInstancesFor([mysql, REDIS], [1, 2]), [
      { spec: mysql },
      { spec: REDIS, slot: 1 },
      { spec: REDIS, slot: 2 },
    ]);
  });
});

describe("uniqueSharedSpecs", () => {
  it("keeps the first spec per name, in reference order", () => {
    const db = mysqlSpec("db");
    const other = plainSpec("pg");
    assert.deepEqual(
      uniqueSharedSpecs([{ spec: db }, { spec: other }, { spec: { ...db, memoryMb: 1 } }]),
      [db, other],
    );
  });
});

describe("ensureSharedServices", () => {
  it("reuses a running container with a matching fingerprint", async () => {
    const spec = plainSpec("warm");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-warm"],
      labels: { "clack-svc-shared-warm": { "clack.settings": settingsFingerprint(spec) } },
    });
    const deps = depsWith(docker);
    const ensured = await ensureSharedServices({
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps,
    });
    assert.deepEqual(docker.created, []);
    assert.deepEqual(docker.removed, []);
    expect(deps.probeTcp).toHaveBeenCalledTimes(1);
    expect(deps.probeTcp).toHaveBeenCalledWith("clack-svc-shared-warm", 5432, 1000);
    assert.deepEqual(ensured, [
      {
        name: "warm",
        host: "clack-svc-shared-warm",
        port: 5432,
        image: "postgres:16",
        tmpfs: false,
      },
    ]);
  });

  it("cold-creates with the settings label and a generated root password", async () => {
    const spec = mysqlSpec("cold");
    const docker = fakeDocker();
    const ensured = await ensureSharedServices({
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
      randomPassword: () => "generated-pw",
    });
    assert.equal(docker.created.length, 1);
    expect(docker.created[0]).toMatchObject({
      name: "clack-svc-shared-cold",
      body: {
        Env: ["MYSQL_ROOT_PASSWORD=generated-pw"],
        Labels: { "clack.settings": settingsFingerprint(spec) },
      },
    });
    expect(ensured[0]).toMatchObject({ slotIsolation: "mysql", rootPassword: "generated-pw" });
  });

  it("reuses a mysql container this process created", async () => {
    const spec = mysqlSpec("again");
    const docker = fakeDocker();
    const opts = {
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
      randomPassword: () => "pw-1",
    };
    await ensureSharedServices(opts);
    const ensured = await ensureSharedServices(opts);
    assert.equal(docker.created.length, 1);
    assert.equal(ensured[0].rootPassword, "pw-1");
  });

  it("recreates on a fingerprint mismatch when no other run is active", async () => {
    const spec = plainSpec("changed");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-changed"],
      labels: { "clack-svc-shared-changed": { "clack.settings": "stale" } },
    });
    await ensureSharedServices({
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
    });
    assert.deepEqual(docker.removed, ["clack-svc-shared-changed"]);
    assert.deepEqual(
      docker.created.map((c) => c.name),
      ["clack-svc-shared-changed"],
    );
  });

  it("reuses a mismatched container while another run is active, and warns", async () => {
    const spec = plainSpec("busy");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-busy"],
      labels: { "clack-svc-shared-busy": { "clack.settings": "stale" } },
    });
    await ensureSharedServices({
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => false,
      deps: depsWith(docker),
    });
    assert.deepEqual(docker.created, []);
    assert.deepEqual(docker.removed, []);
    expect(logger.warn).toHaveBeenCalledWith(
      "Tester shared service busy (clack-svc-shared-busy): settings changed; reusing the current container until no other tester run is active",
    );
  });

  it("throws when a stopped container is in use by another run", async () => {
    const spec = plainSpec("stopped");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-stopped"],
      stopped: ["clack-svc-shared-stopped"],
      labels: { "clack-svc-shared-stopped": { "clack.settings": settingsFingerprint(spec) } },
    });
    const err = await expectServiceError(
      ensureSharedServices({
        instances: [{ spec }],
        declared: [spec],
        tester: TESTER,
        canRecreate: () => false,
        deps: depsWith(docker),
      }),
      "provision_failed",
    );
    assert.match(err.message, /is stopped or unreachable while other tester runs use it/);
    assert.deepEqual(docker.removed, []);
  });

  it("removes only the container whose creation failed when a later instance fails", async () => {
    const reused = plainSpec("kept");
    const fresh = plainSpec("fresh");
    const failing = plainSpec("broken");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-kept"],
      labels: { "clack-svc-shared-kept": { "clack.settings": settingsFingerprint(reused) } },
      failCreateFor: "clack-svc-shared-broken",
    });
    await expectServiceError(
      ensureSharedServices({
        instances: [{ spec: reused }, { spec: fresh }, { spec: failing }],
        declared: [reused, fresh, failing],
        tester: TESTER,
        canRecreate: () => true,
        deps: depsWith(docker),
      }),
      "provision_failed",
    );
    assert.deepEqual(docker.removed, ["clack-svc-shared-broken"]);
    assert.ok(docker.containers.has("clack-svc-shared-kept"));
    assert.ok(docker.containers.has("clack-svc-shared-fresh"));
  });

  it("creates once when two ensures of the same instance overlap", async () => {
    const spec = plainSpec("racy");
    const docker = fakeDocker();
    const opts = {
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
    };
    await Promise.all([ensureSharedServices(opts), ensureSharedServices(opts)]);
    assert.equal(docker.created.length, 1);
    assert.deepEqual(docker.removed, []);
  });

  it("returns [] for no instances after the guards", async () => {
    const docker = fakeDocker();
    const ensured = await ensureSharedServices({
      instances: [],
      declared: [],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
    });
    assert.deepEqual(ensured, []);
    assert.deepEqual(docker.calls, []);
  });
});
