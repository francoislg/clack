import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { watch, existsSync, type FSWatcher, type WatchListener } from "node:fs";
import { logger } from "./logger.js";
import { startPluginEntryWatcher, PLUGIN_ENTRY_DEBOUNCE_MS } from "./pluginEntryWatcher.js";
import { stub } from "./testStubs.js";

vi.mock("node:fs", () => ({
  watch: vi.fn(),
  existsSync: vi.fn(),
}));

vi.mock("./logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ENTRY = "/plugins/foo/index.js";

describe("startPluginEntryWatcher", () => {
  let listeners: WatchListener<string>[];
  let watchers: { on: Mock; close: Mock }[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    listeners = [];
    watchers = [];
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(watch).mockImplementation((_dir, listener) => {
      listeners.push(listener);
      const watcher = { on: vi.fn(), close: vi.fn() };
      watchers.push(watcher);
      return stub<FSWatcher>(watcher);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls onChange once after the debounce on a rename naming the entry", () => {
    const onChange = vi.fn();
    startPluginEntryWatcher([ENTRY], onChange);
    expect(watch).toHaveBeenCalledWith("/plugins/foo", expect.any(Function));
    listeners[0]("rename", "index.js");
    vi.advanceTimersByTime(PLUGIN_ENTRY_DEBOUNCE_MS - 1);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(ENTRY);
  });

  it("calls onChange once after the debounce on a change naming the entry", () => {
    const onChange = vi.fn();
    startPluginEntryWatcher([ENTRY], onChange);
    listeners[0]("change", "index.js");
    vi.advanceTimersByTime(PLUGIN_ENTRY_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(ENTRY);
  });

  it("calls onChange once for a burst of events", () => {
    const onChange = vi.fn();
    startPluginEntryWatcher([ENTRY], onChange);
    listeners[0]("rename", "index.js");
    listeners[0]("change", "index.js");
    vi.advanceTimersByTime(200);
    listeners[0]("change", "index.js");
    vi.advanceTimersByTime(PLUGIN_ENTRY_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("ignores events for another filename", () => {
    const onChange = vi.fn();
    startPluginEntryWatcher([ENTRY], onChange);
    listeners[0]("change", "notes.json");
    vi.advanceTimersByTime(PLUGIN_ENTRY_DEBOUNCE_MS * 2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("skips an entry whose directory is missing", () => {
    vi.mocked(existsSync).mockReturnValue(false);
    startPluginEntryWatcher([ENTRY], vi.fn());
    expect(existsSync).toHaveBeenCalledWith("/plugins/foo");
    expect(watch).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("attaches an error handler and the stop function closes every watcher", () => {
    const stop = startPluginEntryWatcher([ENTRY, "/plugins/bar/main.js"], vi.fn());
    expect(watchers).toHaveLength(2);
    for (const w of watchers) expect(w.on).toHaveBeenCalledWith("error", expect.any(Function));
    stop();
    for (const w of watchers) expect(w.close).toHaveBeenCalledTimes(1);
  });

  it("keeps watching the other entries when watch throws for one", () => {
    vi.mocked(watch).mockImplementationOnce(() => {
      throw new Error("EMFILE");
    });
    const onChange = vi.fn();
    expect(() => startPluginEntryWatcher([ENTRY, "/plugins/bar/main.js"], onChange)).not.toThrow();
    expect(watch).toHaveBeenCalledTimes(2);
    expect(watch).toHaveBeenLastCalledWith("/plugins/bar", expect.any(Function));
    expect(watchers).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(ENTRY));
    listeners[0]("change", "main.js");
    vi.advanceTimersByTime(PLUGIN_ENTRY_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledWith("/plugins/bar/main.js");
  });

  it("stop cancels a pending change", () => {
    const onChange = vi.fn();
    const stop = startPluginEntryWatcher([ENTRY], onChange);
    listeners[0]("change", "index.js");
    stop();
    vi.advanceTimersByTime(PLUGIN_ENTRY_DEBOUNCE_MS);
    expect(onChange).not.toHaveBeenCalled();
  });
});
