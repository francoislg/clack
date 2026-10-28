import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { watch, existsSync, readdirSync, type FSWatcher } from "fs";
import { join } from "path";
import { startConfigWatcher } from "./configWatcher.js";
import { stub } from "./testStubs.js";
import { checkConnectionToolMappings } from "./streaming/toolMappingCoverage.js";
import { installAllPinnedMcpServers } from "./mcpInstaller.js";
import { config as dotenvConfig } from "dotenv";
import { warmPool } from "./claude/warmPool.js";

vi.mock("fs", () => ({
  watch: vi.fn(),
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  readdirSync: vi.fn(),
}));
vi.mock("dotenv", () => ({ config: vi.fn() }));
vi.mock("./mcp.js", () => ({ resetMcpCache: vi.fn() }));
vi.mock("./mcpInstaller.js", () => ({ installAllPinnedMcpServers: vi.fn() }));
vi.mock("./streaming/toolMappingLoader.js", () => ({ resetToolMappingCache: vi.fn() }));
vi.mock("./streaming/toolMappingCoverage.js", () => ({
  checkConnectionToolMappings: vi.fn(async () => {}),
}));
vi.mock("./config.js", () => ({
  getDefaultConfigurationDir: vi.fn(() => "/default-config"),
  getConfigurationDir: vi.fn(() => "/user-config"),
  getDataDir: vi.fn(() => "/data"),
  getConfig: vi.fn(() => ({})),
}));
vi.mock("./userSkillsBodyCache.js", () => ({ clearUserSkillBodyCache: vi.fn() }));
vi.mock("./logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("./secureDir.js", () => ({ getAuthDirSync: vi.fn(() => "/secure/auth") }));
vi.mock("./secretRegistration.js", () => ({ registerCredentialSecrets: vi.fn() }));
vi.mock("./claude/warmPool.js", () => ({ warmPool: { discardAll: vi.fn() } }));

const configJsonPath = join(process.cwd(), "data", "config.json");
const mcpJsonPath = join(process.cwd(), "data", "mcp.json");
const envPath = join("/secure/auth", ".env");

describe("startConfigWatcher", () => {
  let watchers: Array<{ close: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> }>;

  beforeEach(() => {
    vi.useFakeTimers();
    watchers = [];
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readdirSync).mockReturnValue([]);
    vi.mocked(watch).mockImplementation(() => {
      const watcher = { close: vi.fn(), on: vi.fn() };
      watchers.push(watcher);
      return stub<FSWatcher>(watcher);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function emitChange(path: string): void {
    const call = vi.mocked(watch).mock.calls.find(([watchedPath]) => watchedPath === path);
    const listener = call?.[1];
    if (typeof listener !== "function") throw new Error(`no listener for ${path}`);
    listener("change", "config.json");
  }

  it("calls the config.json callback once after the debounce", () => {
    const onConfigJsonChange = vi.fn();
    startConfigWatcher({ onConfigJsonChange });

    emitChange(configJsonPath);
    expect(onConfigJsonChange).toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(500);
    expect(onConfigJsonChange).toHaveBeenCalledTimes(1);
  });

  it("checks connection tool mappings after an mcp.json change", () => {
    vi.mocked(installAllPinnedMcpServers).mockResolvedValue({ failed: [] });
    startConfigWatcher({ onConfigJsonChange: vi.fn() });

    emitChange(mcpJsonPath);
    vi.advanceTimersByTime(500);

    expect(checkConnectionToolMappings).toHaveBeenCalledTimes(1);
  });

  it("discards warm spares after reloading a changed .env", () => {
    vi.mocked(installAllPinnedMcpServers).mockResolvedValue({ failed: [] });
    startConfigWatcher({ onConfigJsonChange: vi.fn() });

    emitChange(envPath);
    vi.advanceTimersByTime(500);

    expect(warmPool.discardAll).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dotenvConfig).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(warmPool.discardAll).mock.invocationCallOrder[0],
    );
  });

  it("closes every watcher and drops a pending change when stopped", () => {
    const onConfigJsonChange = vi.fn();
    const stop = startConfigWatcher({ onConfigJsonChange });

    emitChange(configJsonPath);
    stop();
    vi.advanceTimersByTime(500);

    expect(watchers.length).toBeGreaterThan(0);
    for (const watcher of watchers) expect(watcher.close).toHaveBeenCalledTimes(1);
    expect(onConfigJsonChange).toHaveBeenCalledTimes(0);
  });
});
