import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import type { ServiceConfigFileDeps } from "../serviceConfigFile.js";
import {
  loadResolvedTesterServices,
  loadSharedTesterServices,
  loadTesterServices,
  type TesterServiceSpec,
} from "./servicesConfig.js";

const VALID_FILE = {
  services: [
    {
      name: "mysql",
      image: "mysql:8",
      memoryMb: 384,
      port: 3306,
      env: { MYSQL_ROOT_PASSWORD: "root" },
      args: ["--performance-schema=OFF"],
      tmpfs: ["/var/lib/mysql"],
    },
    { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 },
  ],
};

function depsFor(content: string | null, path = "cfg/repo/tester_services.json") {
  const deps: ServiceConfigFileDeps = {
    resolveInstructionFile: () => (content === null ? null : path),
    readTextFile: () => {
      if (content === null) throw new Error("should not read");
      return content;
    },
  };
  return deps;
}

describe("loadTesterServices", () => {
  it("returns null services when no file exists in either tier", () => {
    const result = loadTesterServices("repo", depsFor(null));
    assert.deepEqual(result, { ok: true, services: null, baseline: null });
  });

  it("parses a valid file", () => {
    const result = loadTesterServices("repo", depsFor(JSON.stringify(VALID_FILE)));
    assert.equal(result.ok, true);
    const services = (result as { ok: true; services: TesterServiceSpec[] }).services;
    assert.equal(services.length, 2);
    assert.equal(services[0].name, "mysql");
    assert.deepEqual(services[0].tmpfs, ["/var/lib/mysql"]);
    assert.equal(services[1].env, undefined);
  });

  it("resolves through the injected instruction-file chain with the repo-scoped filename", () => {
    let requested: string | null = null;
    const deps: ServiceConfigFileDeps = {
      resolveInstructionFile: (filename) => {
        requested = filename;
        return null;
      },
      readTextFile: () => "",
    };
    loadTesterServices("acme-monorepo", deps);
    assert.equal(requested, "acme-monorepo/tester_services.json");
  });

  it("fails (not null) on malformed JSON", () => {
    const result = loadTesterServices("repo", depsFor("{ nope"));
    assert.equal(result.ok, false);
    assert.match((result as { ok: false; error: string }).error, /Invalid JSON/);
  });

  it("fails on an unreadable file", () => {
    const deps: ServiceConfigFileDeps = {
      resolveInstructionFile: () => "cfg/repo/tester_services.json",
      readTextFile: () => {
        throw new Error("EACCES");
      },
    };
    const result = loadTesterServices("repo", deps);
    assert.equal(result.ok, false);
    assert.match((result as { ok: false; error: string }).error, /Failed to read/);
  });

  it("rejects duplicate service names", () => {
    const file = {
      services: [
        { name: "mysql", image: "mysql:8", memoryMb: 384, port: 3306 },
        { name: "mysql", image: "mysql:9", memoryMb: 128, port: 3307 },
      ],
    };
    const result = loadTesterServices("repo", depsFor(JSON.stringify(file)));
    assert.equal(result.ok, false);
    assert.match((result as { ok: false; error: string }).error, /duplicate service name 'mysql'/);
  });

  it("rejects an invalid name, port, and missing memoryMb", () => {
    for (const service of [
      { name: "MySQL", image: "mysql:8", memoryMb: 384, port: 3306 },
      { name: "mysql", image: "mysql:8", memoryMb: 384, port: 0 },
      { name: "mysql", image: "mysql:8", port: 3306 },
    ]) {
      const result = loadTesterServices("repo", depsFor(JSON.stringify({ services: [service] })));
      assert.equal(result.ok, false, JSON.stringify(service));
    }
  });

  it("rejects relative tmpfs paths", () => {
    const file = {
      services: [
        { name: "mysql", image: "mysql:8", memoryMb: 384, port: 3306, tmpfs: ["var/lib/mysql"] },
      ],
    };
    const result = loadTesterServices("repo", depsFor(JSON.stringify(file)));
    assert.equal(result.ok, false);
    assert.match((result as { ok: false; error: string }).error, /absolute container path/);
  });

  it("accepts an empty services array as ok with zero services", () => {
    const result = loadTesterServices("repo", depsFor(JSON.stringify({ services: [] })));
    assert.deepEqual(result, { ok: true, services: [], baseline: null });
  });

  it("parses both run services and shared references", () => {
    const file = {
      services: [
        { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 },
        { name: "mysql", shared: "shared-mysql" },
      ],
    };
    const result = loadTesterServices("repo", depsFor(JSON.stringify(file)));
    assert.deepEqual(result, { ok: true, services: file.services, baseline: null });
  });

  it("rejects an entry mixing run fields and a shared reference", () => {
    const file = {
      services: [{ name: "mysql", shared: "shared-mysql", image: "mysql:8" }],
    };
    const result = loadTesterServices("repo", depsFor(JSON.stringify(file)));
    assert.equal(result.ok, false);
  });

  it("rejects a duplicate name across a run service and a reference", () => {
    const file = {
      services: [
        { name: "mysql", image: "mysql:8", memoryMb: 384, port: 3306 },
        { name: "mysql", shared: "shared-mysql" },
      ],
    };
    const result = loadTesterServices("repo", depsFor(JSON.stringify(file)));
    assert.match(errorOf(result), /duplicate service name 'mysql'/);
  });
});

function errorOf(result: { ok: true } | { ok: false; error: string }): string {
  if (result.ok) {
    assert.fail("expected a failed result");
  }
  return result.error;
}

const SHARED_PATH = "cfg/tester_shared_services.json";
const REPO_PATH = "cfg/repo/tester_services.json";

function multiFileDeps(files: { repo?: unknown; shared?: unknown }) {
  const paths: Record<string, string> = {};
  const contents: Record<string, string> = {};
  if (files.repo !== undefined) {
    paths["repo/tester_services.json"] = REPO_PATH;
    contents[REPO_PATH] = JSON.stringify(files.repo);
  }
  if (files.shared !== undefined) {
    paths["tester_shared_services.json"] = SHARED_PATH;
    contents[SHARED_PATH] = JSON.stringify(files.shared);
  }
  const resolveInstructionFile = vi.fn<ServiceConfigFileDeps["resolveInstructionFile"]>(
    (name) => paths[name] ?? null,
  );
  const readTextFile = vi.fn<ServiceConfigFileDeps["readTextFile"]>((path) => {
    const content = contents[path];
    if (content === undefined) throw new Error(`unexpected read ${path}`);
    return content;
  });
  return { resolveInstructionFile, readTextFile };
}

function wasResolved(deps: ReturnType<typeof multiFileDeps>, name: string): boolean {
  return deps.resolveInstructionFile.mock.calls.some(([requested]) => requested === name);
}

const SHARED_MYSQL = {
  name: "shared-mysql",
  image: "mysql:8",
  memoryMb: 512,
  port: 3306,
  slotIsolation: "mysql",
};
const SHARED_REDIS = {
  name: "shared-redis",
  image: "redis:7",
  memoryMb: 64,
  port: 6379,
  slotIsolation: "redis",
};
const SHARED_TYPESENSE = {
  name: "shared-typesense",
  image: "typesense/typesense:27.1",
  memoryMb: 256,
  port: 8108,
  slotIsolation: "typesense",
};

describe("loadSharedTesterServices", () => {
  it("returns no services when the shared file is absent", () => {
    const deps = multiFileDeps({});
    assert.deepEqual(loadSharedTesterServices(deps), { ok: true, services: [] });
    assert.ok(wasResolved(deps, "tester_shared_services.json"));
    assert.equal(deps.readTextFile.mock.calls.length, 0);
  });

  it("parses a valid shared file", () => {
    const deps = multiFileDeps({ shared: { services: [SHARED_MYSQL, SHARED_REDIS] } });
    assert.deepEqual(loadSharedTesterServices(deps), {
      ok: true,
      services: [SHARED_MYSQL, SHARED_REDIS],
    });
  });

  it("rejects a duplicate shared service name", () => {
    const deps = multiFileDeps({
      shared: { services: [SHARED_MYSQL, { ...SHARED_REDIS, name: "shared-mysql" }] },
    });
    assert.match(errorOf(loadSharedTesterServices(deps)), /duplicate service name 'shared-mysql'/);
  });

  it("rejects a name reserved for per-slot Redis containers", () => {
    const deps = multiFileDeps({ shared: { services: [{ ...SHARED_REDIS, name: "redis-s3" }] } });
    assert.match(errorOf(loadSharedTesterServices(deps)), /reserved for per-slot Redis/);
  });

  it("rejects MYSQL_ROOT_PASSWORD and MYSQL_DATABASE on a mysql-isolated service", () => {
    for (const key of ["MYSQL_ROOT_PASSWORD", "MYSQL_DATABASE"]) {
      const deps = multiFileDeps({
        shared: { services: [{ ...SHARED_MYSQL, env: { [key]: "x" } }] },
      });
      assert.match(errorOf(loadSharedTesterServices(deps)), /Clack generates the root password/);
    }
  });

  it("rejects two services with the same slotIsolation kind", () => {
    const deps = multiFileDeps({
      shared: { services: [SHARED_MYSQL, { ...SHARED_MYSQL, name: "other-mysql" }] },
    });
    assert.match(errorOf(loadSharedTesterServices(deps)), /slotIsolation 'mysql'/);
  });

  it("accepts a typesense-isolated service", () => {
    const deps = multiFileDeps({ shared: { services: [SHARED_MYSQL, SHARED_TYPESENSE] } });
    assert.deepEqual(loadSharedTesterServices(deps), {
      ok: true,
      services: [SHARED_MYSQL, SHARED_TYPESENSE],
    });
  });

  it("rejects two typesense-isolated services", () => {
    const deps = multiFileDeps({
      shared: { services: [SHARED_TYPESENSE, { ...SHARED_TYPESENSE, name: "other-typesense" }] },
    });
    assert.match(
      errorOf(loadSharedTesterServices(deps)),
      /more than one service declares slotIsolation 'typesense'/,
    );
  });
});

describe("loadResolvedTesterServices", () => {
  it("returns empty arrays without reading the shared file when the repo file is absent", () => {
    const deps = multiFileDeps({ shared: { services: [SHARED_MYSQL] } });
    assert.deepEqual(loadResolvedTesterServices("repo", deps), {
      ok: true,
      services: { run: [], shared: [], sharedDeclared: [], baseline: null },
    });
    assert.equal(wasResolved(deps, "tester_shared_services.json"), false);
    assert.equal(deps.readTextFile.mock.calls.length, 0);
  });

  it("ignores an invalid shared file when the repo has only run services", () => {
    const runService = { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 };
    const deps = multiFileDeps({
      repo: { services: [runService] },
      shared: { services: [{ ...SHARED_REDIS, name: "redis-s1" }] },
    });
    assert.deepEqual(loadResolvedTesterServices("repo", deps), {
      ok: true,
      services: { run: [runService], shared: [], sharedDeclared: [], baseline: null },
    });
    assert.equal(wasResolved(deps, "tester_shared_services.json"), false);
  });

  it("fails on a reference to an unknown shared service", () => {
    const deps = multiFileDeps({
      repo: { services: [{ name: "mysql", shared: "missing" }] },
      shared: { services: [SHARED_MYSQL] },
    });
    assert.deepEqual(loadResolvedTesterServices("repo", deps), {
      ok: false,
      error: "tester_services: entry 'mysql' references unknown shared service 'missing'",
    });
  });

  it("propagates a shared-file error", () => {
    const deps = multiFileDeps({
      repo: { services: [{ name: "mysql", shared: "shared-mysql" }] },
      shared: { services: [{ ...SHARED_REDIS, name: "redis-s1" }] },
    });
    assert.match(errorOf(loadResolvedTesterServices("repo", deps)), /reserved for per-slot Redis/);
  });

  it("splits run services and resolves references under their entry names", () => {
    const runService = { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 };
    const deps = multiFileDeps({
      repo: { services: [runService, { name: "mysql", shared: "shared-mysql" }] },
      shared: { services: [SHARED_MYSQL, SHARED_REDIS] },
    });
    assert.deepEqual(loadResolvedTesterServices("repo", deps), {
      ok: true,
      services: {
        run: [runService],
        shared: [{ entryName: "mysql", spec: SHARED_MYSQL }],
        sharedDeclared: [SHARED_MYSQL, SHARED_REDIS],
        baseline: null,
      },
    });
  });

  describe("baseline", () => {
    const MYSQL_ERROR =
      "tester_services: baseline requires a reference to a shared service with slotIsolation 'mysql'";
    const TYPESENSE_ERROR =
      "tester_services: baseline.prefixEnv requires a reference to a shared service with slotIsolation 'typesense'";
    const BASELINE = { build: "npm run build", check: "npm run check" };
    const MYSQL_REF = { name: "mysql", shared: "shared-mysql" };
    const TYPESENSE_REF = { name: "typesense", shared: "shared-typesense" };

    function resolvedWith(baseline: unknown, services: unknown[]) {
      return loadResolvedTesterServices(
        "repo",
        multiFileDeps({
          repo: { services, baseline },
          shared: { services: [SHARED_MYSQL, SHARED_REDIS, SHARED_TYPESENSE] },
        }),
      );
    }

    it("applies the defaults to a valid baseline with a mysql-isolated reference", () => {
      const result = resolvedWith(BASELINE, [MYSQL_REF]);
      assert.deepEqual(result, {
        ok: true,
        services: {
          run: [],
          shared: [{ entryName: "mysql", spec: SHARED_MYSQL }],
          sharedDeclared: [SHARED_MYSQL, SHARED_REDIS, SHARED_TYPESENSE],
          baseline: {
            build: "npm run build",
            check: "npm run check",
            prepare: [],
            isolatedPaths: [],
            clonePaths: [],
            resetAfterIdleMinutes: 30,
            env: {},
            modeEnv: {},
            ports: {},
          },
        },
      });
    });

    it("fails when the repo file has no shared references", () => {
      const runService = { name: "redis", image: "redis:7", memoryMb: 64, port: 6379 };
      assert.equal(errorOf(resolvedWith(BASELINE, [runService])), MYSQL_ERROR);
    });

    it("fails when no shared reference is mysql-isolated", () => {
      assert.equal(
        errorOf(resolvedWith(BASELINE, [{ name: "redis", shared: "shared-redis" }])),
        MYSQL_ERROR,
      );
    });

    it("requires a typesense-isolated reference for prefixEnv", () => {
      const baseline = { ...BASELINE, prefixEnv: "TYPESENSE_PREFIX" };
      assert.equal(errorOf(resolvedWith(baseline, [MYSQL_REF])), TYPESENSE_ERROR);
      const result = resolvedWith(baseline, [MYSQL_REF, TYPESENSE_REF]);
      assert.equal(result.ok, true);
    });

    it("rejects an unknown key", () => {
      const result = loadTesterServices(
        "repo",
        depsFor(JSON.stringify({ services: [MYSQL_REF], baseline: { ...BASELINE, extra: 1 } })),
      );
      assert.equal(result.ok, false);
    });

    it("rejects a lowercase env key in env or ports", () => {
      for (const baseline of [
        { ...BASELINE, env: { lower_key: "x" } },
        { ...BASELINE, ports: { lower_port: 3000 } },
      ]) {
        const result = loadTesterServices(
          "repo",
          depsFor(JSON.stringify({ services: [MYSQL_REF], baseline })),
        );
        assert.match(errorOf(result), /Invalid key in record/, JSON.stringify(baseline));
      }
    });

    it("is null on both loaders when the file has no baseline", () => {
      const file = { services: [MYSQL_REF] };
      const repo = loadTesterServices("repo", depsFor(JSON.stringify(file)));
      assert.deepEqual(repo, { ok: true, services: [MYSQL_REF], baseline: null });
      const resolved = loadResolvedTesterServices(
        "repo",
        multiFileDeps({ repo: file, shared: { services: [SHARED_MYSQL] } }),
      );
      assert.ok(resolved.ok);
      assert.equal(resolved.services.baseline, null);
    });
  });
});
