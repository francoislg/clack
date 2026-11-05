import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  canonicalJson,
  ensureSharedServices,
  onSharedServiceRecreated,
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

describe("canonicalJson", () => {
  it("sorts object keys at every depth and keeps array order", () => {
    assert.equal(
      canonicalJson({ b: 1, a: { d: [2, 1], c: undefined, b: null } }),
      '{"a":{"b":null,"d":[2,1]},"b":1}',
    );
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

describe("onSharedServiceRecreated", () => {
  function optsFor(spec: SharedTesterServiceSpec, docker: ReturnType<typeof fakeDocker>) {
    return {
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
      randomPassword: () => "pw",
    };
  }

  it("fires when a container this process started disappears", async () => {
    const spec = mysqlSpec("event-replaced");
    const docker = fakeDocker();
    const listener = vi.fn();
    const unsubscribe = onSharedServiceRecreated(listener);
    try {
      await ensureSharedServices(optsFor(spec, docker));
      expect(listener).not.toHaveBeenCalled();

      docker.containers.delete("clack-svc-shared-event-replaced");
      await ensureSharedServices(optsFor(spec, docker));
      expect(listener).toHaveBeenCalledWith({
        name: "event-replaced",
        container: "clack-svc-shared-event-replaced",
        slotIsolation: "mysql",
      });
      expect(logger.warn).toHaveBeenCalledWith(
        "Tester shared service event-replaced (clack-svc-shared-event-replaced) disappeared; recreating it",
      );
    } finally {
      unsubscribe();
    }
  });

  it("fires when a container this process started is recreated for changed settings", async () => {
    const spec = mysqlSpec("event-changed");
    const docker = fakeDocker();
    const listener = vi.fn();
    const unsubscribe = onSharedServiceRecreated(listener);
    try {
      await ensureSharedServices(optsFor(spec, docker));
      await ensureSharedServices(optsFor({ ...spec, memoryMb: spec.memoryMb + 1 }, docker));
      assert.deepEqual(docker.removed, ["clack-svc-shared-event-changed"]);
      expect(listener).toHaveBeenCalledWith({
        name: "event-changed",
        container: "clack-svc-shared-event-changed",
        slotIsolation: "mysql",
      });
    } finally {
      unsubscribe();
    }
  });

  it("fires when a container this process started stops answering", async () => {
    const spec = mysqlSpec("event-unreachable");
    const docker = fakeDocker();
    const listener = vi.fn();
    const unsubscribe = onSharedServiceRecreated(listener);
    try {
      await ensureSharedServices(optsFor(spec, docker));
      await ensureSharedServices({
        ...optsFor(spec, docker),
        deps: depsWith(docker, {
          probeTcp: vi.fn(async () => true).mockResolvedValueOnce(false),
        }),
      });
      assert.deepEqual(docker.removed, ["clack-svc-shared-event-unreachable"]);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("does not fire for a container another process left behind", async () => {
    const spec = plainSpec("event-foreign");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-event-foreign"],
      labels: { "clack-svc-shared-event-foreign": { "clack.settings": "stale" } },
    });
    const listener = vi.fn();
    const unsubscribe = onSharedServiceRecreated(listener);
    try {
      await ensureSharedServices(optsFor(spec, docker));
      assert.deepEqual(docker.removed, ["clack-svc-shared-event-foreign"]);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("stops calling a listener once unsubscribed", async () => {
    const spec = plainSpec("event-unsubscribed");
    const docker = fakeDocker();
    const listener = vi.fn();
    const unsubscribe = onSharedServiceRecreated(listener);
    await ensureSharedServices(optsFor(spec, docker));
    unsubscribe();
    docker.containers.delete("clack-svc-shared-event-unsubscribed");
    await ensureSharedServices(optsFor(spec, docker));
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps notifying the other listeners when one throws", async () => {
    const spec = plainSpec("event-throws");
    const docker = fakeDocker();
    const throwing = vi.fn(() => {
      throw new Error("listener broke");
    });
    const listener = vi.fn();
    const unsubscribers = [onSharedServiceRecreated(throwing), onSharedServiceRecreated(listener)];
    try {
      await ensureSharedServices(optsFor(spec, docker));
      docker.containers.delete("clack-svc-shared-event-throws");
      await ensureSharedServices(optsFor(spec, docker));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        "Tester shared services: recreated listener failed for clack-svc-shared-event-throws: listener broke",
      );
    } finally {
      for (const unsubscribe of unsubscribers) unsubscribe();
    }
  });
});

describe("replacing a stopped shared container", () => {
  function optsFor(spec: SharedTesterServiceSpec, docker: ReturnType<typeof fakeDocker>) {
    return {
      instances: [{ spec }],
      declared: [spec],
      tester: TESTER,
      canRecreate: () => true,
      deps: depsWith(docker),
    };
  }

  it("logs an OOM kill with its exit code and finish time", async () => {
    const spec = plainSpec("oom");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-oom"],
      oomKilled: ["clack-svc-shared-oom"],
      labels: { "clack-svc-shared-oom": { "clack.settings": settingsFingerprint(spec) } },
    });
    await ensureSharedServices(optsFor(spec, docker));
    expect(logger.warn).toHaveBeenCalledWith(
      "Tester shared service oom (clack-svc-shared-oom) was OOM-killed (status exited, exit code 137, finished at 2026-11-05T18:00:00Z); replacing it",
    );
    assert.deepEqual(docker.removed, ["clack-svc-shared-oom"]);
  });

  it("logs a plain replacement at info level", async () => {
    const spec = plainSpec("exited");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-exited"],
      stopped: ["clack-svc-shared-exited"],
      labels: { "clack-svc-shared-exited": { "clack.settings": settingsFingerprint(spec) } },
    });
    await ensureSharedServices(optsFor(spec, docker));
    expect(logger.info).toHaveBeenCalledWith(
      "Tester shared service exited (clack-svc-shared-exited): replacing it (status exited, exit code 0, finished at 2026-11-05T18:00:00Z)",
    );
  });

  it("still replaces the container when the inspect returns an error", async () => {
    const spec = plainSpec("inspect-500");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-inspect-500"],
      stopped: ["clack-svc-shared-inspect-500"],
      failContainerInspectFor: "clack-svc-shared-inspect-500",
    });
    await ensureSharedServices(optsFor(spec, docker));
    expect(logger.warn).toHaveBeenCalledWith(
      "Tester shared service inspect-500 (clack-svc-shared-inspect-500): inspect before replacing returned HTTP 500",
    );
    assert.deepEqual(
      docker.created.map((c) => c.name),
      ["clack-svc-shared-inspect-500"],
    );
  });

  it("still replaces the container when the inspect request fails", async () => {
    const spec = plainSpec("inspect-dropped");
    const docker = fakeDocker({
      existing: ["clack-svc-shared-inspect-dropped"],
      stopped: ["clack-svc-shared-inspect-dropped"],
      rejectContainerInspectFor: "clack-svc-shared-inspect-dropped",
    });
    await ensureSharedServices(optsFor(spec, docker));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Tester shared service inspect-dropped \(clack-svc-shared-inspect-dropped\): inspect before replacing failed: /,
      ),
    );
    assert.deepEqual(
      docker.created.map((c) => c.name),
      ["clack-svc-shared-inspect-dropped"],
    );
  });
});
