import { describe, it, expect } from "vitest";
import {
  classifyRequest,
  filterContainerList,
  validateCreateBody,
  type CreateBodyLimits,
} from "./validation.js";

const ALLOWLIST = ["mysql:8.0", "redis:7"];
const MIB = 1024 * 1024;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface TestHostConfig {
  [key: string]: Json;
}

interface TestBody {
  [key: string]: Json;
}

describe("classifyRequest", () => {
  it.each([
    ["GET", "/_ping", { kind: "ping" }],
    ["HEAD", "/_ping", { kind: "ping" }],
    ["GET", "/images/mysql%3A8.0/json", { kind: "imageInspect", image: "mysql:8.0" }],
    ["POST", "/images/create?fromImage=mysql&tag=8.0", { kind: "imagePull", image: "mysql:8.0" }],
    [
      "GET",
      "/containers/json?all=1&filters=x",
      { kind: "containerList", query: "all=1&filters=x" },
    ],
    [
      "POST",
      "/containers/create?name=clack-svc-web-db",
      { kind: "containerCreate", name: "clack-svc-web-db" },
    ],
    [
      "POST",
      "/containers/clack-svc-web-db/start",
      { kind: "containerStart", name: "clack-svc-web-db" },
    ],
    [
      "POST",
      "/containers/clack-svc-web-db/stop",
      { kind: "containerStop", name: "clack-svc-web-db" },
    ],
    [
      "DELETE",
      "/containers/clack-svc-web-db?force=1",
      { kind: "containerRemove", name: "clack-svc-web-db", query: "force=1" },
    ],
    [
      "GET",
      "/containers/clack-svc-web-db/json",
      { kind: "containerInspect", name: "clack-svc-web-db" },
    ],
  ])("accepts %s %s", (method, path, route) => {
    expect(classifyRequest(method, path, ALLOWLIST)).toEqual({ ok: true, route });
  });

  it("strips an API version prefix", () => {
    expect(classifyRequest("POST", "/v1.43/containers/clack-svc-web-db/start", ALLOWLIST)).toEqual({
      ok: true,
      route: { kind: "containerStart", name: "clack-svc-web-db" },
    });
    expect(classifyRequest("GET", "/v1.41/_ping", ALLOWLIST)).toEqual({
      ok: true,
      route: { kind: "ping" },
    });
  });

  it.each([
    ["GET", "/containers/clack/json"],
    ["GET", "/images/%E0%A4%A/json"],
    ["POST", "/containers/clack/stop"],
    ["DELETE", "/containers/clack-playwright?force=1"],
    ["POST", "/containers/clack-svc-web-db/exec"],
    ["POST", "/containers/clack-svc-web-db/attach"],
    ["GET", "/containers/clack-svc-web-db/logs"],
    ["GET", "/volumes"],
    ["POST", "/volumes/create"],
    ["GET", "/networks"],
    ["GET", "/info"],
    ["GET", "/events"],
    ["POST", "/build"],
    ["GET", "/images/postgres%3A16/json"],
    ["POST", "/images/create?fromImage=postgres&tag=16"],
    ["POST", "/images/create?fromImage=mysql"],
    ["POST", "/images/create?fromImage=mysql&tag=8.0&fromSrc=http://x"],
    ["POST", "/containers/create?name=web-db"],
    ["POST", "/containers/create"],
    ["POST", "/containers/create?name=clack-svc-web-db&platform=linux"],
    ["GET", "/containers/clack-svc-x/../clack/json"],
  ])("refuses %s %s", (method, path) => {
    const result = classifyRequest(method, path, ALLOWLIST);
    expect(result.ok).toBe(false);
  });

  it.each([
    ["DELETE", "/containers/clack-svc-launcher?force=1"],
    ["POST", "/containers/clack-svc-launcher/stop"],
    ["POST", "/containers/clack-svc-launcher/start"],
    ["GET", "/containers/clack-svc-launcher/json"],
    ["POST", "/containers/create?name=clack-svc-launcher"],
  ])("refuses %s %s on the launcher itself", (method, path) => {
    expect(classifyRequest(method, path, ALLOWLIST)).toEqual({
      ok: false,
      reason: "Container 'clack-svc-launcher' is the service launcher itself",
    });
  });
});

function hostConfig(extra: TestHostConfig = {}): TestHostConfig {
  return {
    Memory: 256 * MIB,
    MemorySwap: 256 * MIB,
    NetworkMode: "clack-svc",
    Tmpfs: { "/var/lib/mysql": "" },
    SecurityOpt: ["no-new-privileges"],
    ...extra,
  };
}

function validBody(overrides: TestBody = {}): TestBody {
  return {
    Image: "mysql:8.0",
    Env: ["MYSQL_ROOT_PASSWORD=root"],
    Cmd: ["--innodb-buffer-pool-size=64M"],
    HostConfig: hostConfig(),
    ...overrides,
  };
}

const LIMITS: CreateBodyLimits = {
  allowlist: ALLOWLIST,
  budgetMb: 1024,
  usedMb: 0,
  name: "clack-svc-web-db",
  allowLoopbackPublish: false,
};

function reasonOf(body: TestBody, limits: CreateBodyLimits = LIMITS): string {
  const result = validateCreateBody(body, limits);
  if (result.ok) throw new Error("expected a refusal");
  return result.reason;
}

describe("validateCreateBody", () => {
  it("accepts a MySQL body with 256 MB and a tmpfs", () => {
    expect(validateCreateBody(validBody(), LIMITS)).toEqual({ ok: true });
  });

  it.each<[string, Json]>([
    ["Binds", ["/:/host"]],
    ["Privileged", true],
    ["CapAdd", ["SYS_ADMIN"]],
    ["Devices", [{ PathOnHost: "/dev/sda" }]],
    ["PortBindings", { "3306/tcp": [{ HostIp: "", HostPort: "3306" }] }],
    ["PidMode", "host"],
    ["IpcMode", "host"],
    ["UsernsMode", "host"],
    ["Mounts", [{ Type: "bind", Source: "/" }]],
  ])("refuses HostConfig.%s, naming it", (field, value) => {
    expect(reasonOf(validBody({ HostConfig: hostConfig({ [field]: value }) }))).toContain(
      `HostConfig.${field} is not allowed`,
    );
  });

  it("refuses an unknown top-level field, naming it", () => {
    expect(reasonOf(validBody({ Volumes: { "/data": {} } }))).toContain("Volumes is not allowed");
  });

  it("accepts string Labels", () => {
    expect(validateCreateBody(validBody({ Labels: { "clack.settings": "abc" } }), LIMITS)).toEqual({
      ok: true,
    });
  });

  it("still refuses another unknown top-level field alongside Labels", () => {
    expect(
      reasonOf(validBody({ Labels: { "clack.settings": "abc" }, Entrypoint: ["/bin/sh"] })),
    ).toContain("Entrypoint is not allowed");
  });

  it("refuses Labels with a non-string value", () => {
    expect(reasonOf(validBody({ Labels: { "clack.settings": 1 } }))).toContain("Labels");
  });

  it("refuses an image outside the allowlist", () => {
    expect(reasonOf(validBody({ Image: "postgres:16" }))).toContain("Image");
  });

  it("refuses a body that exceeds the budget", () => {
    expect(reasonOf(validBody(), { ...LIMITS, budgetMb: 300, usedMb: 256 })).toContain(
      "HostConfig.Memory",
    );
  });

  it("accepts a body that exactly fills the budget", () => {
    expect(validateCreateBody(validBody(), { ...LIMITS, budgetMb: 512, usedMb: 256 })).toEqual({
      ok: true,
    });
  });

  it("refuses a missing Memory", () => {
    const body = validBody({
      HostConfig: {
        MemorySwap: 256 * MIB,
        NetworkMode: "clack-svc",
        SecurityOpt: ["no-new-privileges"],
      },
    });
    expect(reasonOf(body)).toContain("HostConfig.Memory");
  });

  it("refuses a MemorySwap that differs from Memory", () => {
    expect(reasonOf(validBody({ HostConfig: hostConfig({ MemorySwap: 512 * MIB }) }))).toContain(
      "HostConfig.MemorySwap",
    );
  });

  it("refuses a NetworkMode other than clack-svc", () => {
    expect(reasonOf(validBody({ HostConfig: hostConfig({ NetworkMode: "host" }) }))).toContain(
      "HostConfig.NetworkMode",
    );
  });

  it("refuses a missing SecurityOpt", () => {
    const { SecurityOpt: _securityOpt, ...host } = hostConfig();
    expect(reasonOf(validBody({ HostConfig: host }))).toContain("HostConfig.SecurityOpt");
  });

  it("refuses a SecurityOpt other than no-new-privileges", () => {
    expect(
      reasonOf(validBody({ HostConfig: hostConfig({ SecurityOpt: ["seccomp=unconfined"] }) })),
    ).toContain("HostConfig.SecurityOpt");
  });

  it("refuses a missing HostConfig", () => {
    const { HostConfig: _hostConfig, ...body } = validBody();
    expect(reasonOf(body)).toContain("HostConfig");
  });

  describe("repo services", () => {
    const REPO_LIMITS: CreateBodyLimits = {
      ...LIMITS,
      name: "clack-svc-repo-acme-app-db",
      allowLoopbackPublish: true,
    };
    const LOOPBACK_BINDING = { "27017/tcp": [{ HostIp: "127.0.0.1", HostPort: "" }] };

    function repoBody(extraHostConfig: TestHostConfig = {}): TestBody {
      return validBody({
        Labels: { "clack.repo-service": "true" },
        ExposedPorts: { "27017/tcp": {} },
        HostConfig: hostConfig({
          RestartPolicy: { Name: "unless-stopped" },
          PortBindings: LOOPBACK_BINDING,
          ...extraHostConfig,
        }),
      });
    }

    it("refuses PortBindings on a tester service, even with loopback publishing on", () => {
      const body = validBody({
        ExposedPorts: { "27017/tcp": {} },
        HostConfig: hostConfig({ PortBindings: LOOPBACK_BINDING }),
      });
      expect(reasonOf(body, { ...LIMITS, allowLoopbackPublish: true })).toBe(
        "HostConfig.PortBindings is not allowed",
      );
    });

    it("refuses a RestartPolicy on a tester service", () => {
      const body = validBody({
        HostConfig: hostConfig({ RestartPolicy: { Name: "unless-stopped" } }),
      });
      expect(reasonOf(body)).toBe("HostConfig.RestartPolicy is not allowed");
    });

    it("accepts a labelled repo service publishing one port on loopback", () => {
      expect(validateCreateBody(repoBody(), REPO_LIMITS)).toEqual({ ok: true });
    });

    it("refuses a loopback binding when loopback publishing is off", () => {
      expect(reasonOf(repoBody(), { ...REPO_LIMITS, allowLoopbackPublish: false })).toBe(
        "HostConfig.PortBindings: loopback publishing is not enabled on this launcher",
      );
    });

    it("refuses a binding on 0.0.0.0, naming the host IP", () => {
      const body = repoBody({
        PortBindings: { "27017/tcp": [{ HostIp: "0.0.0.0", HostPort: "" }] },
      });
      expect(reasonOf(body, REPO_LIMITS)).toBe(
        "HostConfig.PortBindings: host IP '0.0.0.0' is not allowed; only 127.0.0.1",
      );
    });

    it("refuses two bindings", () => {
      const body = repoBody({
        PortBindings: {
          "27017/tcp": [
            { HostIp: "127.0.0.1", HostPort: "" },
            { HostIp: "127.0.0.1", HostPort: "27018" },
          ],
        },
      });
      expect(reasonOf(body, REPO_LIMITS)).toBe(
        "HostConfig.PortBindings must bind exactly one <port>/tcp",
      );
    });

    it("refuses a loopback binding with no ExposedPorts", () => {
      const { ExposedPorts: _exposedPorts, ...body } = repoBody();
      expect(reasonOf(body, REPO_LIMITS)).toBe("ExposedPorts must list exactly the bound port");
    });

    it("refuses ExposedPorts that do not list the bound port", () => {
      const body = { ...repoBody(), ExposedPorts: { "6379/tcp": {} } };
      expect(reasonOf(body, REPO_LIMITS)).toBe("ExposedPorts must list exactly the bound port");
    });

    it("refuses ExposedPorts on a repo service without a port binding", () => {
      const body = validBody({
        Labels: { "clack.repo-service": "true" },
        ExposedPorts: { "27017/tcp": {} },
        HostConfig: hostConfig({ RestartPolicy: { Name: "unless-stopped" } }),
      });
      expect(reasonOf(body, REPO_LIMITS)).toBe(
        "ExposedPorts is only allowed with a loopback port binding",
      );
    });

    it("refuses a non-numeric HostPort", () => {
      const body = repoBody({
        PortBindings: { "27017/tcp": [{ HostIp: "127.0.0.1", HostPort: "abc" }] },
      });
      expect(reasonOf(body, REPO_LIMITS)).toBe(
        "HostConfig.PortBindings: HostPort must be empty or a port number",
      );
    });

    it("accepts a fixed numeric HostPort", () => {
      const body = repoBody({
        PortBindings: { "27017/tcp": [{ HostIp: "127.0.0.1", HostPort: "27017" }] },
      });
      expect(validateCreateBody(body, REPO_LIMITS)).toEqual({ ok: true });
    });

    it("refuses PortBindings on a repo-prefixed name without the label", () => {
      const body = validBody({
        ExposedPorts: { "27017/tcp": {} },
        HostConfig: hostConfig({ PortBindings: LOOPBACK_BINDING }),
      });
      expect(reasonOf(body, REPO_LIMITS)).toBe("HostConfig.PortBindings is not allowed");
    });

    it("refuses a RestartPolicy other than unless-stopped", () => {
      expect(reasonOf(repoBody({ RestartPolicy: { Name: "always" } }), REPO_LIMITS)).toContain(
        "HostConfig.RestartPolicy",
      );
    });

    it("accepts a repo service with a RestartPolicy and no ports, loopback publishing off", () => {
      const body = validBody({
        Labels: { "clack.repo-service": "true" },
        HostConfig: hostConfig({ RestartPolicy: { Name: "unless-stopped" } }),
      });
      expect(validateCreateBody(body, { ...REPO_LIMITS, allowLoopbackPublish: false })).toEqual({
        ok: true,
      });
    });
  });
});

describe("filterContainerList", () => {
  it("keeps only service containers", () => {
    const payload = [
      { Names: ["/clack"] },
      { Names: ["/clack-playwright"] },
      { Names: ["/clack-svc-web-db"] },
      { Names: ["/clack-svc-launcher"] },
      { Names: ["/clack-svc-"] },
      { Id: "no-names" },
    ];
    expect(filterContainerList(payload)).toEqual([{ Names: ["/clack-svc-web-db"] }]);
  });

  it("returns an empty list for a non-array payload", () => {
    expect(filterContainerList({ message: "nope" })).toEqual([]);
  });
});
