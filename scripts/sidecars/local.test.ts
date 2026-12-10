import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSecureDirSync, getSidecarSecretsDir } from "../../src/secureDir.js";
import { getSidecarsPath, loadSidecars } from "../../src/sidecars/config.js";
import type { SidecarsFile } from "../../src/sidecars/schema.js";
import { runLocalSidecars, STATUS_FORMAT, type LocalRunnerDeps } from "./local.js";
import { sidecarHash } from "./plan.js";

vi.mock("../../src/sidecars/config.js", () => ({
  loadSidecars: vi.fn(),
  getSidecarsPath: vi.fn(),
}));
vi.mock("../../src/secureDir.js", () => ({
  getSecureDirSync: vi.fn(),
  getSidecarSecretsDir: vi.fn(),
  initSecureDir: vi.fn(),
}));

const TOKEN = "a".repeat(32);
const SECURE = resolve("/secure");
const SC = resolve("/sc");

const iapSidecars: SidecarsFile = {
  metabase: {
    kind: "googleIap",
    port: 8100,
    upstream: "https://metabase.example.com",
    allow: ["GET *"],
    credential: "sa.json",
    authHeader: "authorization",
  },
};

interface Harness {
  deps: LocalRunnerDeps;
  docker: ReturnType<typeof vi.fn<LocalRunnerDeps["docker"]>>;
  writeFile: ReturnType<typeof vi.fn<LocalRunnerDeps["writeFile"]>>;
  log: ReturnType<typeof vi.fn<LocalRunnerDeps["log"]>>;
  sleep: ReturnType<typeof vi.fn<LocalRunnerDeps["sleep"]>>;
}

interface DockerScript {
  imageExists?: boolean;
  ps?: string;
  networks?: string;
  statuses: string[];
}

function scriptDocker(docker: Harness["docker"], script: DockerScript): void {
  let poll = 0;
  docker.mockImplementation(async (argv) => {
    if (argv[0] === "image" && argv[1] === "inspect") {
      if (script.imageExists === true) return { stdout: "[]" };
      throw new Error("No such image");
    }
    if (argv[0] === "ps") return { stdout: script.ps ?? "" };
    if (argv[0] === "network" && argv[1] === "ls") return { stdout: script.networks ?? "" };
    if (argv[0] === "inspect") {
      const status = script.statuses[Math.min(poll, script.statuses.length - 1)];
      poll += 1;
      return { stdout: `${status}\n` };
    }
    return { stdout: "" };
  });
}

function createHarness(overrides: Partial<LocalRunnerDeps> = {}): Harness {
  const docker = vi.fn<LocalRunnerDeps["docker"]>();
  const writeFile = vi.fn<LocalRunnerDeps["writeFile"]>();
  const log = vi.fn<LocalRunnerDeps["log"]>();
  const sleep = vi.fn<LocalRunnerDeps["sleep"]>().mockResolvedValue(undefined);
  const deps: LocalRunnerDeps = {
    docker,
    listFiles: vi.fn<LocalRunnerDeps["listFiles"]>().mockReturnValue(["src/sidecarProxy/main.ts"]),
    readFile: vi.fn<LocalRunnerDeps["readFile"]>().mockReturnValue("content"),
    exists: vi.fn<LocalRunnerDeps["exists"]>().mockReturnValue(false),
    writeFile,
    sha256File: vi.fn<LocalRunnerDeps["sha256File"]>().mockReturnValue("credhash"),
    randomHex: vi.fn<LocalRunnerDeps["randomHex"]>().mockReturnValue(TOKEN),
    sleep,
    now: vi.fn<LocalRunnerDeps["now"]>().mockReturnValue(0),
    log,
    env: { CLACK_SIDECAR_SECRETS_DIR: "/sc" },
    ...overrides,
  };
  return { deps, docker, writeFile, log, sleep };
}

function argvs(docker: Harness["docker"]): string[][] {
  return docker.mock.calls.map(([argv]) => argv);
}

function indexOfCall(docker: Harness["docker"], prefix: string[]): number {
  return argvs(docker).findIndex((argv) => prefix.every((part, i) => argv[i] === part));
}

describe("runLocalSidecars", () => {
  beforeEach(() => {
    vi.mocked(getSidecarsPath).mockReturnValue("/data/sidecars.json");
    vi.mocked(getSecureDirSync).mockReturnValue(SECURE);
    vi.mocked(getSidecarSecretsDir).mockReturnValue(SC);
  });

  it("starts a fresh googleIap sidecar", async () => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    const h = createHarness();
    scriptDocker(h.docker, { statuses: ["starting", "healthy"] });

    expect(await runLocalSidecars(h.deps)).toBe(0);

    expect(loadSidecars).toHaveBeenCalledWith("/data/sidecars.json");
    const build = argvs(h.docker).find((argv) => argv[0] === "build");
    expect(build?.slice(0, 4)).toEqual(["build", "--target", "sidecar-proxy", "-t"]);
    expect(build?.[4]).toMatch(/^clack:sidecar-proxy-[0-9a-f]{16}$/);
    expect(build?.[5]).toBe(".");

    expect(h.writeFile).toHaveBeenCalledWith(
      join(SECURE, "sidecar-tokens", "metabase"),
      `${TOKEN}\n`,
      0o600,
    );
    expect(h.writeFile).toHaveBeenCalledWith(
      join(SC, ".entries", "metabase.json"),
      JSON.stringify({ name: "metabase", entry: iapSidecars.metabase }),
      0o644,
    );

    const networkCreate = indexOfCall(h.docker, ["network", "create", "clack-sc-metabase"]);
    const rm = indexOfCall(h.docker, ["rm", "-f", "clack-sc-metabase"]);
    const run = indexOfCall(h.docker, ["run"]);
    expect(networkCreate).toBeGreaterThanOrEqual(0);
    expect(rm).toBeGreaterThan(networkCreate);
    expect(run).toBeGreaterThan(rm);
    const runArgv = argvs(h.docker)[run];
    expect(runArgv).toContain(`sc-metabase-${TOKEN}`);
    const p = runArgv.indexOf("-p");
    expect(runArgv[p + 1]).toBe("127.0.0.1:8100:8100");
    expect(runArgv).toContain(build?.[4]);

    expect(h.docker).toHaveBeenCalledWith(["inspect", "-f", STATUS_FORMAT, "clack-sc-metabase"]);
    expect(h.sleep).toHaveBeenCalledTimes(1);
    expect(h.sleep).toHaveBeenCalledWith(1000);
    expect(h.log).toHaveBeenCalledWith("✓ 1 sidecar(s) running");
  });

  it("returns 1 without running anything when a credential is missing", async () => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    const h = createHarness({ sha256File: vi.fn<LocalRunnerDeps["sha256File"]>() });
    scriptDocker(h.docker, { imageExists: true, statuses: ["healthy"] });

    expect(await runLocalSidecars(h.deps)).toBe(1);

    expect(h.deps.sha256File).toHaveBeenCalledWith(join(SC, "metabase", "sa.json"));
    expect(h.log).toHaveBeenCalledWith(`Missing credential files under ${SC}: metabase/sa.json`);
    expect(indexOfCall(h.docker, ["run"])).toBe(-1);
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it("leaves an unchanged sidecar alone", async () => {
    const sidecars: SidecarsFile = { web: { kind: "custom", port: 9000, image: "nginx:1.27" } };
    vi.mocked(loadSidecars).mockReturnValue(sidecars);
    const token = "b".repeat(32);
    const hash = sidecarHash(sidecars.web, "nginx:1.27", undefined, token);
    const h = createHarness({
      exists: vi.fn<LocalRunnerDeps["exists"]>().mockReturnValue(true),
      readFile: vi.fn<LocalRunnerDeps["readFile"]>().mockReturnValue(`${token}\n`),
    });
    scriptDocker(h.docker, {
      ps: JSON.stringify({
        Names: "clack-sc-web",
        State: "running",
        Labels: `clack.sidecar-hash=${hash}`,
      }),
      networks: "clack-sc-web\n",
      statuses: ["running"],
    });

    expect(await runLocalSidecars(h.deps)).toBe(0);

    expect(h.deps.readFile).toHaveBeenCalledWith(join(SECURE, "sidecar-tokens", "web"));
    expect(indexOfCall(h.docker, ["run"])).toBe(-1);
    expect(indexOfCall(h.docker, ["build"])).toBe(-1);
    expect(h.writeFile).not.toHaveBeenCalled();
    expect(h.sleep).toHaveBeenCalledTimes(4);
    expect(h.log).toHaveBeenCalledWith("✓ 1 sidecar(s) running (unchanged: web)");
  });

  it("returns 1 when a sidecar never becomes healthy", async () => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    let clock = 0;
    const h = createHarness({
      now: vi.fn<LocalRunnerDeps["now"]>(() => clock),
      sleep: vi.fn<LocalRunnerDeps["sleep"]>(async (ms) => {
        clock += ms;
      }),
    });
    scriptDocker(h.docker, { imageExists: true, statuses: ["starting"] });

    expect(await runLocalSidecars(h.deps)).toBe(1);

    expect(h.deps.sleep).toHaveBeenCalledTimes(60);
    expect(h.log).toHaveBeenCalledWith(
      "Sidecar metabase is not healthy after 60s; see: docker logs clack-sc-metabase",
    );
  });

  it("returns 1 and logs the error when docker rejects", async () => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    const h = createHarness();
    h.docker.mockImplementation(async (argv) => {
      if (argv[0] === "ps") throw new Error("Cannot connect to the Docker daemon");
      return { stdout: "" };
    });

    expect(await runLocalSidecars(h.deps)).toBe(1);

    expect(h.log).toHaveBeenCalledWith("Cannot connect to the Docker daemon");
  });

  it("passes SIDECAR_PROXY_MEM_MB to the container", async () => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    const h = createHarness({
      env: { CLACK_SIDECAR_SECRETS_DIR: "/sc", SIDECAR_PROXY_MEM_MB: "96" },
    });
    scriptDocker(h.docker, { imageExists: true, statuses: ["healthy"] });

    expect(await runLocalSidecars(h.deps)).toBe(0);

    const runArgv = argvs(h.docker)[indexOfCall(h.docker, ["run"])];
    expect(runArgv[runArgv.indexOf("--memory") + 1]).toBe("96m");
  });

  it("defaults the memory cap to 128 MB", async () => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    const h = createHarness();
    scriptDocker(h.docker, { imageExists: true, statuses: ["healthy"] });

    expect(await runLocalSidecars(h.deps)).toBe(0);

    const runArgv = argvs(h.docker)[indexOfCall(h.docker, ["run"])];
    expect(runArgv[runArgv.indexOf("--memory") + 1]).toBe("128m");
  });

  it.each(["0", "abc"])("returns 1 when SIDECAR_PROXY_MEM_MB is %s", async (value) => {
    vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
    const h = createHarness({
      env: { CLACK_SIDECAR_SECRETS_DIR: "/sc", SIDECAR_PROXY_MEM_MB: value },
    });

    expect(await runLocalSidecars(h.deps)).toBe(1);

    expect(h.log).toHaveBeenCalledWith("SIDECAR_PROXY_MEM_MB must be a positive integer");
    expect(h.docker).not.toHaveBeenCalled();
  });

  describe("secrets dir placement", () => {
    const data = resolve(process.cwd(), "data");

    it.each([
      ["equals", data],
      ["lies inside", resolve(data, "sidecar-secrets")],
      ["contains", process.cwd()],
    ])("refuses a secrets dir that %s the data directory", async (_relation, secretsDir) => {
      vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
      vi.mocked(getSidecarSecretsDir).mockReturnValue(secretsDir);
      const h = createHarness();

      expect(await runLocalSidecars(h.deps)).toBe(1);

      expect(h.log).toHaveBeenCalledWith(
        `CLACK_SIDECAR_SECRETS_DIR (${secretsDir}) must not equal, lie inside, or contain the data directory (${data})`,
      );
      expect(h.docker).not.toHaveBeenCalled();
    });

    const secure = resolve("/x/secure");

    it.each([
      ["equals", secure],
      ["lies inside", resolve(secure, "sidecars")],
      ["contains", resolve("/x")],
    ])("refuses a secrets dir that %s the credentials directory", async (_relation, secretsDir) => {
      vi.mocked(loadSidecars).mockReturnValue(iapSidecars);
      vi.mocked(getSecureDirSync).mockReturnValue(secure);
      vi.mocked(getSidecarSecretsDir).mockReturnValue(secretsDir);
      const h = createHarness();

      expect(await runLocalSidecars(h.deps)).toBe(1);

      expect(h.log).toHaveBeenCalledWith(
        `CLACK_SIDECAR_SECRETS_DIR (${secretsDir}) must not equal, lie inside, or contain the credentials directory (${secure})`,
      );
      expect(h.docker).not.toHaveBeenCalled();
    });
  });

  it("returns 1 when sidecars.json is invalid", async () => {
    vi.mocked(loadSidecars).mockImplementation(() => {
      throw new Error("/data/sidecars.json is invalid");
    });
    const h = createHarness();

    expect(await runLocalSidecars(h.deps)).toBe(1);

    expect(h.log).toHaveBeenCalledWith("/data/sidecars.json is invalid");
    expect(h.docker).not.toHaveBeenCalled();
  });
});
