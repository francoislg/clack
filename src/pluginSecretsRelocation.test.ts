import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "dotenv";
import {
  relocatePluginSecrets,
  type PluginSecretsRelocationFs,
  type PluginSecretsRelocationDeps,
} from "./pluginSecretsRelocation.js";

const AUTH_ENV = join("/secure/auth", ".env");
const BRAVE_ENV = pluginEnv("brave-image-search");

function pluginEnv(plugin: string): string {
  return join("/secure/plugins", plugin, ".env");
}

interface Mocks {
  readFile: ReturnType<typeof vi.fn<PluginSecretsRelocationFs["readFile"]>>;
  writeFile: ReturnType<typeof vi.fn<PluginSecretsRelocationFs["writeFile"]>>;
  chmod: ReturnType<typeof vi.fn<PluginSecretsRelocationFs["chmod"]>>;
  info: ReturnType<typeof vi.fn<PluginSecretsRelocationDeps["logger"]["info"]>>;
  warn: ReturnType<typeof vi.fn<PluginSecretsRelocationDeps["logger"]["warn"]>>;
}

let mocks: Mocks;
let deps: PluginSecretsRelocationDeps;
let files: Map<string, string>;

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
}

beforeEach(() => {
  files = new Map();
  mocks = {
    readFile: vi.fn<PluginSecretsRelocationFs["readFile"]>(async (path) => {
      const content = files.get(path);
      if (content === undefined) throw enoent(path);
      return Buffer.from(content, "utf8");
    }),
    writeFile: vi.fn<PluginSecretsRelocationFs["writeFile"]>(async (path, data) => {
      files.set(path, data);
    }),
    chmod: vi.fn<PluginSecretsRelocationFs["chmod"]>(async () => {}),
    info: vi.fn<PluginSecretsRelocationDeps["logger"]["info"]>(),
    warn: vi.fn<PluginSecretsRelocationDeps["logger"]["warn"]>(),
  };
  deps = {
    fs: { readFile: mocks.readFile, writeFile: mocks.writeFile, chmod: mocks.chmod },
    getAuthDir: vi.fn(async () => "/secure/auth"),
    getPluginSecretsDir: vi.fn(async (plugin: string) => `/secure/plugins/${plugin}`),
    logger: { info: mocks.info, warn: mocks.warn },
  };
});

describe("relocatePluginSecrets", () => {
  it("does nothing when the source .env is missing", async () => {
    await relocatePluginSecrets(deps);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("moves a key into the plugin .env and keeps every other source line", async () => {
    files.set(AUTH_ENV, "# header\nOTHER=1\n\nBRAVE_API_KEY=test-key-123\n# trailer\nLAST=2\n");
    await relocatePluginSecrets(deps);
    expect(parse(files.get(BRAVE_ENV) ?? "")).toEqual({ BRAVE_API_KEY: "test-key-123" });
    expect(mocks.writeFile).toHaveBeenCalledWith(BRAVE_ENV, expect.any(String), { mode: 0o600 });
    expect(mocks.writeFile).toHaveBeenCalledWith(AUTH_ENV, expect.any(String), { mode: 0o600 });
    expect(files.get(AUTH_ENV)).toBe("# header\nOTHER=1\n\n# trailer\nLAST=2\n");
    expect(mocks.chmod).not.toHaveBeenCalled();
    expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining("BRAVE_API_KEY"));
    expect(String(mocks.info.mock.calls[0][0])).not.toContain("test-key-123");
  });

  it("removes an export-prefixed source line", async () => {
    files.set(AUTH_ENV, "export GIPHY_API_KEY=test-key-123\nOTHER=1\n");
    await relocatePluginSecrets(deps);
    expect(parse(files.get(pluginEnv("giphy")) ?? "")).toEqual({
      GIPHY_API_KEY: "test-key-123",
    });
    expect(files.get(AUTH_ENV)).toBe("OTHER=1\n");
  });

  it("keeps the target's value when it already defines the key", async () => {
    files.set(AUTH_ENV, "BRAVE_API_KEY=test-key-123\nOTHER=1\n");
    files.set(BRAVE_ENV, "BRAVE_API_KEY=test-key-target\n");
    await relocatePluginSecrets(deps);
    expect(files.get(BRAVE_ENV)).toBe("BRAVE_API_KEY=test-key-target\n");
    expect(mocks.writeFile).not.toHaveBeenCalledWith(
      BRAVE_ENV,
      expect.anything(),
      expect.anything(),
    );
    expect(files.get(AUTH_ENV)).toBe("OTHER=1\n");
  });

  it("appends to an existing target and chmods it 0600", async () => {
    files.set(AUTH_ENV, "BRAVE_API_KEY=test-key-123\n");
    files.set(BRAVE_ENV, "SOMETHING=else");
    await relocatePluginSecrets(deps);
    expect(parse(files.get(BRAVE_ENV) ?? "")).toEqual({
      SOMETHING: "else",
      BRAVE_API_KEY: "test-key-123",
    });
    expect(mocks.chmod).toHaveBeenCalledWith(BRAVE_ENV, 0o600);
  });

  it("skips keys absent from the source", async () => {
    files.set(AUTH_ENV, "OTHER=1\n");
    await relocatePluginSecrets(deps);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(deps.getPluginSecretsDir).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it("changes nothing on a second run", async () => {
    files.set(AUTH_ENV, "BRAVE_API_KEY=test-key-123\nTMDB_READ_TOKEN=test-key-456\nOTHER=1\n");
    await relocatePluginSecrets(deps);
    mocks.writeFile.mockClear();
    mocks.chmod.mockClear();
    await relocatePluginSecrets(deps);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.chmod).not.toHaveBeenCalled();
  });

  it("warns naming the key, keeps its source line and moves a later key when the target write fails", async () => {
    files.set(AUTH_ENV, "BRAVE_API_KEY=test-key-123\nGIPHY_API_KEY=test-key-456\nOTHER=1\n");
    mocks.writeFile.mockRejectedValueOnce(new Error("disk full"));
    await relocatePluginSecrets(deps);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    const warning = String(mocks.warn.mock.calls[0][0]);
    expect(warning).toContain("BRAVE_API_KEY");
    expect(warning).toContain("brave-image-search");
    expect(warning).toContain(AUTH_ENV);
    expect(warning).not.toContain("test-key-123");
    expect(files.get(AUTH_ENV)).toBe("BRAVE_API_KEY=test-key-123\nOTHER=1\n");
    expect(parse(files.get(pluginEnv("giphy")) ?? "")).toEqual({
      GIPHY_API_KEY: "test-key-456",
    });
  });

  it("warns and keeps the source line when the read-back differs", async () => {
    const source = "BRAVE_API_KEY=test-key-123\n";
    files.set(AUTH_ENV, source);
    mocks.writeFile.mockImplementationOnce(async (path) => {
      files.set(path, "BRAVE_API_KEY=wrong\n");
    });
    await relocatePluginSecrets(deps);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("BRAVE_API_KEY"));
    expect(files.get(AUTH_ENV)).toBe(source);
  });

  it('round-trips a value containing ", \\ and =', async () => {
    const value = 'test-key-123"a\\b=c';
    files.set(AUTH_ENV, `GEMINI_API_KEY='${value}'\n`);
    await relocatePluginSecrets(deps);
    expect(parse(files.get(pluginEnv("gemini-image")) ?? "").GEMINI_API_KEY).toBe(value);
    expect(files.get(AUTH_ENV)).toBe("");
  });

  it("round-trips a value containing both quote characters", async () => {
    const value = `test-key-123'"\\=`;
    files.set(AUTH_ENV, `GEMINI_API_KEY=\`${value}\`\n`);
    await relocatePluginSecrets(deps);
    expect(parse(files.get(pluginEnv("gemini-image")) ?? "").GEMINI_API_KEY).toBe(value);
  });

  it("leaves a multi-line definition in both files and warns", async () => {
    const source =
      'BRAVE_API_KEY="test-key-123\nsecond-line"\nGIPHY_API_KEY=test-key-456\nOTHER=1\n';
    files.set(AUTH_ENV, source);
    await relocatePluginSecrets(deps);
    expect(mocks.writeFile).not.toHaveBeenCalledWith(
      BRAVE_ENV,
      expect.anything(),
      expect.anything(),
    );
    expect(files.get(AUTH_ENV)).toBe('BRAVE_API_KEY="test-key-123\nsecond-line"\nOTHER=1\n');
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    const warning = String(mocks.warn.mock.calls[0][0]);
    expect(warning).toContain("BRAVE_API_KEY");
    expect(warning).toContain("by hand");
    expect(warning).not.toContain("test-key-123");
  });
});
