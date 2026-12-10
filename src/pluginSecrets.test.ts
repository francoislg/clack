import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPluginSecretsCache,
  type PluginSecretsDeps,
  type PluginSecretsFs,
  readPluginSecret,
} from "./pluginSecrets.js";
import { enoent } from "./secureDir.testHelpers.js";

const SECURE = resolve("/secure");
const BASE = join(SECURE, "plugins");
const GOOGLE_ENV = join(BASE, "google", ".env");

function createDeps() {
  return {
    fs: {
      statSync: vi.fn<PluginSecretsFs["statSync"]>(),
      realpathSync: vi.fn<PluginSecretsFs["realpathSync"]>(),
      readFileSync: vi.fn<PluginSecretsFs["readFileSync"]>(),
    },
    getSecureDirSync: vi.fn<PluginSecretsDeps["getSecureDirSync"]>(),
    registerSecret: vi.fn<PluginSecretsDeps["registerSecret"]>(),
    warn: vi.fn<PluginSecretsDeps["warn"]>(),
  };
}

type Deps = ReturnType<typeof createDeps>;

let deps: Deps;
let files: Map<string, { content: string; mtimeMs: number }>;

beforeEach(() => {
  clearPluginSecretsCache();
  deps = createDeps();
  files = new Map([[GOOGLE_ENV, { content: "CLIENT_SECRET=s3cret-value\n", mtimeMs: 1 }]]);
  deps.getSecureDirSync.mockReturnValue(SECURE);
  deps.fs.statSync.mockImplementation((p) => {
    const entry = files.get(p);
    if (!entry) throw enoent(p);
    return { mtimeMs: entry.mtimeMs, size: entry.content.length };
  });
  deps.fs.realpathSync.mockImplementation((p) => p);
  deps.fs.readFileSync.mockImplementation((p) => {
    const entry = files.get(p);
    if (!entry) throw enoent(p);
    return entry.content;
  });
});

describe("readPluginSecret", () => {
  it("returns a value from the plugin's .env and registers it for redaction", () => {
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("s3cret-value");
    expect(deps.fs.readFileSync).toHaveBeenCalledWith(GOOGLE_ENV, "utf8");
    expect(deps.registerSecret).toHaveBeenCalledWith("s3cret-value");
  });

  it("does not return another plugin's key", () => {
    expect(readPluginSecret("other", "CLIENT_SECRET", deps)).toBeUndefined();
    expect(deps.fs.statSync).toHaveBeenCalledWith(join(BASE, "other", ".env"));
    expect(deps.fs.readFileSync).not.toHaveBeenCalled();
    expect(deps.registerSecret).not.toHaveBeenCalled();
  });

  it("returns undefined without a warning when the file is missing", () => {
    files.clear();
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBeUndefined();
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it("warns once and returns undefined when the file is unreadable", () => {
    deps.fs.readFileSync.mockImplementation(() => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    });
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBeUndefined();
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBeUndefined();
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.registerSecret).not.toHaveBeenCalled();
  });

  it("throws on a non-plain plugin name and reads nothing", () => {
    expect(() => readPluginSecret("../auth", "X", deps)).toThrow(/Invalid plugin name/);
    expect(deps.fs.statSync).not.toHaveBeenCalled();
    expect(deps.fs.readFileSync).not.toHaveBeenCalled();
  });

  it("throws when the plugin folder resolves outside <secure>/plugins and reads nothing", () => {
    deps.fs.realpathSync.mockImplementation((p) =>
      p.replace(join(BASE, "google"), join(SECURE, "auth")),
    );
    expect(() => readPluginSecret("google", "CLIENT_SECRET", deps)).toThrow(/outside/);
    expect(deps.fs.readFileSync).not.toHaveBeenCalled();
  });

  it("returns undefined without a warning when the file vanishes between the stat and the realpath", () => {
    deps.fs.realpathSync.mockImplementation((p) => {
      throw enoent(p);
    });
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBeUndefined();
    expect(deps.warn).not.toHaveBeenCalled();
    expect(deps.fs.readFileSync).not.toHaveBeenCalled();
  });

  it("returns a valid key from a file that also holds an unparseable line", () => {
    files.set(GOOGLE_ENV, {
      content: "this is not a dotenv line\nCLIENT_SECRET=s3cret-value\n",
      mtimeMs: 1,
    });
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("s3cret-value");
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it("re-reads when the mtime changes and not otherwise", () => {
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("s3cret-value");
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("s3cret-value");
    expect(deps.fs.readFileSync).toHaveBeenCalledTimes(1);

    files.set(GOOGLE_ENV, { content: "CLIENT_SECRET=rotated-value\n", mtimeMs: 2 });
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("rotated-value");
    expect(deps.fs.readFileSync).toHaveBeenCalledTimes(2);
    expect(deps.registerSecret).toHaveBeenLastCalledWith("rotated-value");
  });

  it("re-reads when only the mtime changes and the size stays the same", () => {
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("s3cret-value");

    files.set(GOOGLE_ENV, { content: "CLIENT_SECRET=rotated-valu\n", mtimeMs: 2 });
    expect(readPluginSecret("google", "CLIENT_SECRET", deps)).toBe("rotated-valu");
    expect(deps.fs.readFileSync).toHaveBeenCalledTimes(2);
  });
});
