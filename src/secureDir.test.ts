import { join, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAuthDir,
  getPluginSecretsDir,
  getSecretsDir,
  getSecureDir,
  getSidecarSecretsDir,
  initSecureDir,
  isPlainPluginName,
  resolveSecureDir,
  type SecureDirDeps,
} from "./secureDir.js";
import { createFsMocks, type FsMocks, programFs } from "./secureDir.testHelpers.js";

const nodeFsMocks = vi.hoisted(() => ({
  mkdir: vi.fn<(path: string, options: unknown) => Promise<string | undefined>>(),
  realpath: vi.fn<(path: string) => Promise<string>>(),
}));

// The process-wide getters (`initSecureDir` and the sync getters) use the real fs module.
vi.mock("node:fs/promises", () => nodeFsMocks);

const CWD = resolve("/app");
const DATA = join(CWD, "data");
const SECURE = join(CWD, "secure");
const AUTH = join(SECURE, "auth");
const VAR = resolve("/var");
const PRIVATE_VAR = resolve("/private/var");

let fs: FsMocks;
let deps: SecureDirDeps;

beforeEach(() => {
  fs = createFsMocks();
  deps = { env: {}, cwd: CWD, fs };
});

describe("resolveSecureDir", () => {
  beforeEach(() => {
    programFs(fs, { files: new Map(), dirs: new Set([CWD, DATA]), links: new Map() });
  });

  it("defaults to <cwd>/secure, created 0700", async () => {
    await expect(resolveSecureDir(deps)).resolves.toBe(SECURE);
    expect(fs.mkdir).toHaveBeenCalledWith(SECURE, { recursive: true, mode: 0o700 });
  });

  it("uses CLACK_SECURE_DIR resolved against cwd", async () => {
    deps.env = { CLACK_SECURE_DIR: "../creds" };
    await expect(resolveSecureDir(deps)).resolves.toBe(resolve("/creds"));
  });

  it("refuses the data directory itself, naming the variable", async () => {
    deps.env = { CLACK_SECURE_DIR: "data" };
    await expect(resolveSecureDir(deps)).rejects.toThrow(/CLACK_SECURE_DIR/);
  });

  it("refuses a directory inside data", async () => {
    deps.env = { CLACK_SECURE_DIR: "data/secure" };
    await expect(resolveSecureDir(deps)).rejects.toThrow(/CLACK_SECURE_DIR/);
  });

  it("refuses an ancestor of data", async () => {
    deps.env = { CLACK_SECURE_DIR: "/app" };
    await expect(resolveSecureDir(deps)).rejects.toThrow(/CLACK_SECURE_DIR/);
  });

  it("compares canonical paths through a symlinked parent", async () => {
    programFs(fs, {
      files: new Map(),
      dirs: new Set([CWD, DATA]),
      links: new Map([[resolve("/link"), DATA]]),
    });
    deps.env = { CLACK_SECURE_DIR: "/link/secure" };
    await expect(resolveSecureDir(deps)).rejects.toThrow(join(DATA, "secure"));
  });

  it("returns the canonical path of a symlinked location outside data", async () => {
    programFs(fs, {
      files: new Map(),
      dirs: new Set([CWD, DATA]),
      links: new Map([[VAR, PRIVATE_VAR]]),
    });
    deps.env = { CLACK_SECURE_DIR: "/var/secure" };
    await expect(resolveSecureDir(deps)).resolves.toBe(join(PRIVATE_VAR, "secure"));
  });
});

describe("getAuthDir / getSecretsDir", () => {
  beforeEach(() => {
    programFs(fs, { files: new Map(), dirs: new Set([CWD, DATA]), links: new Map() });
  });

  it("creates <secure>/auth with 0700", async () => {
    await expect(getAuthDir(deps)).resolves.toBe(AUTH);
    expect(fs.mkdir).toHaveBeenCalledWith(AUTH, { recursive: true, mode: 0o700 });
  });

  it("creates <secure>/secrets with 0700", async () => {
    await expect(getSecretsDir(deps)).resolves.toBe(join(SECURE, "secrets"));
    expect(fs.mkdir).toHaveBeenCalledWith(join(SECURE, "secrets"), {
      recursive: true,
      mode: 0o700,
    });
  });
});

describe("getPluginSecretsDir", () => {
  beforeEach(() => {
    programFs(fs, { files: new Map(), dirs: new Set([CWD, DATA]), links: new Map() });
  });

  it("creates <secure>/plugins/<name> with 0700", async () => {
    await expect(getPluginSecretsDir("google", deps)).resolves.toBe(
      join(SECURE, "plugins", "google"),
    );
    expect(fs.mkdir).toHaveBeenCalledWith(join(SECURE, "plugins", "google"), {
      recursive: true,
      mode: 0o700,
    });
  });

  it.each(["", ".", "..", "../auth", "a/b", "a\\b", "-x"])(
    "refuses the non-plain name %j without creating anything",
    async (name) => {
      await expect(getPluginSecretsDir(name, deps)).rejects.toThrow(/Invalid plugin name/);
      expect(fs.mkdir).not.toHaveBeenCalled();
    },
  );
});

describe("getSidecarSecretsDir", () => {
  it("defaults to <cwd>/secure-sidecars", () => {
    expect(getSidecarSecretsDir(deps)).toBe(join(CWD, "secure-sidecars"));
  });

  it("resolves CLACK_SIDECAR_SECRETS_DIR against the cwd", () => {
    expect(getSidecarSecretsDir({ env: { CLACK_SIDECAR_SECRETS_DIR: "../sc" }, cwd: CWD })).toBe(
      resolve("/sc"),
    );
  });
});

describe("isPlainPluginName", () => {
  it("accepts letters, digits, underscore and dash", () => {
    expect(isPlainPluginName("casual-talk")).toBe(true);
    expect(isPlainPluginName("Trivia_2")).toBe(true);
  });

  it.each(["", ".", "..", "a.b", "a/b", "a\\b", "_x"])("rejects %j", (name) => {
    expect(isPlainPluginName(name)).toBe(false);
  });
});

describe("initSecureDir / getSecureDirSync / getAuthDirSync", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("CLACK_SECURE_DIR", "/var/secure");
    nodeFsMocks.mkdir.mockResolvedValue(undefined);
    nodeFsMocks.realpath.mockImplementation(async (p) => p);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sync getters throw before initSecureDir has run", async () => {
    const mod = await import("./secureDir.js");
    expect(() => mod.getSecureDirSync()).toThrow(/initSecureDir\(\) must run/);
    expect(() => mod.getAuthDirSync()).toThrow(/initSecureDir\(\) must run/);
  });

  it("resolves and creates the directory and its auth/secrets subdirectories", async () => {
    const mod = await import("./secureDir.js");
    await expect(mod.initSecureDir()).resolves.toBe(join(VAR, "secure"));
    expect(nodeFsMocks.mkdir).toHaveBeenCalledWith(join(VAR, "secure", "auth"), {
      recursive: true,
      mode: 0o700,
    });
    expect(nodeFsMocks.mkdir).toHaveBeenCalledWith(join(VAR, "secure", "secrets"), {
      recursive: true,
      mode: 0o700,
    });
  });

  it("sync getters return the resolved paths after initSecureDir", async () => {
    nodeFsMocks.realpath.mockImplementation(async (p) =>
      p.startsWith(`${VAR}${sep}`) ? PRIVATE_VAR + p.slice(VAR.length) : p,
    );
    const mod = await import("./secureDir.js");
    await mod.initSecureDir();
    expect(mod.getSecureDirSync()).toBe(join(PRIVATE_VAR, "secure"));
    expect(mod.getAuthDirSync()).toBe(join(PRIVATE_VAR, "secure", "auth"));
  });

  it("leaves the sync getters unset when resolution fails", async () => {
    vi.stubEnv("CLACK_SECURE_DIR", "data");
    const mod = await import("./secureDir.js");
    await expect(mod.initSecureDir()).rejects.toThrow(/must not equal, lie inside, or contain/);
    expect(() => mod.getAuthDirSync()).toThrow(/initSecureDir\(\) must run/);
  });
});

describe("getSecureDir / initSecureDir after a failed resolution", () => {
  beforeEach(() => {
    vi.stubEnv("CLACK_SECURE_DIR", "/var/retry");
    nodeFsMocks.mkdir.mockResolvedValue(undefined);
    nodeFsMocks.realpath.mockImplementation(async (p) => p);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("retries instead of caching the failure", async () => {
    nodeFsMocks.mkdir.mockRejectedValueOnce(new Error("EACCES"));
    await expect(getSecureDir()).rejects.toThrow(/EACCES/);
    await expect(initSecureDir()).resolves.toBe(resolve("/var/retry"));
    await expect(getSecureDir()).resolves.toBe(resolve("/var/retry"));
  });
});
