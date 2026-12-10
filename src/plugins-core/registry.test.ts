import { beforeEach, describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { isPathEntry, loadPlugins, synthesizeErrorResult } from "./registry.js";
import type { OwnerNoticeDeps } from "../slack/ownerDm.js";
import { createClackSdk } from "../plugins-sdk/internal/factory.js";
import type { ClackPlugin, ClackSdk, PluginLoadResult } from "../plugins-sdk/sdk.js";
import { triviaPlugin } from "../plugins/trivia/index.js";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import { resolveLocalPluginFolder, scanLocalPluginFolder } from "./localPluginScan.js";
import { importLocalPlugin } from "./localPluginModule.js";

vi.mock("./localPluginModule.js", () => ({ importLocalPlugin: vi.fn() }));
vi.mock("../config.js", () => ({ getConfig: vi.fn(), getDataDir: vi.fn() }));
vi.mock("../plugins-sdk/internal/factory.js", () => ({
  createClackSdk: vi.fn(),
  defaultClackSdkDeps: {},
}));
vi.mock("../plugins/trivia/index.js", () => ({ triviaPlugin: vi.fn() }));
vi.mock("../plugins/tenor-gif/index.js", () => ({ tenorGifPlugin: vi.fn() }));
vi.mock("../plugins/giphy/index.js", () => ({ giphyPlugin: vi.fn() }));
vi.mock("../plugins/casual-talk/index.js", () => ({ casualTalkPlugin: vi.fn() }));
vi.mock("../plugins/commons-image-search/index.js", () => ({
  commonsImageSearchPlugin: vi.fn(),
}));
vi.mock("../plugins/brave-image-search/index.js", () => ({ braveImageSearchPlugin: vi.fn() }));
vi.mock("../plugins/coverart-image-search/index.js", () => ({
  coverartImageSearchPlugin: vi.fn(),
}));
vi.mock("../plugins/tmdb-image-search/index.js", () => ({ tmdbImageSearchPlugin: vi.fn() }));
vi.mock("../plugins/gemini-image/index.js", () => ({ geminiImagePlugin: vi.fn() }));
vi.mock("../plugins/idler/index.js", () => ({ idlerPlugin: vi.fn() }));
vi.mock("../plugins/geolocation/index.js", () => ({ geolocationPlugin: vi.fn() }));
vi.mock("./localPluginScan.js", () => ({
  resolveLocalPluginFolder: vi.fn(),
  scanLocalPluginFolder: vi.fn(),
}));
vi.mock("../slack/ownerDm.js", () => ({ defaultOwnerNoticeDeps: {} }));

describe("isPathEntry", () => {
  it.each([
    "data/plugins/acme/index.js",
    "data\\plugins\\acme",
    "my-plugin.js",
    "my-plugin.mjs",
    "my-plugin.cjs",
  ])("treats %s as a path entry", (entry) => {
    expect(isPathEntry(entry)).toBe(true);
  });

  it("treats a bare name as a built-in", () => {
    expect(isPathEntry("trivia")).toBe(false);
  });
});

describe("synthesizeErrorResult", () => {
  it("captures an Error's message", () => {
    const result = synthesizeErrorResult("p", new Error("boom"));
    assert.deepEqual(result.errors, ["boom"]);
  });

  it("stringifies non-Error throws", () => {
    const result = synthesizeErrorResult("p", "string-thrown");
    assert.deepEqual(result.errors, ["string-thrown"]);
  });

  it("stringifies null", () => {
    const result = synthesizeErrorResult("p", null);
    assert.deepEqual(result.errors, ["null"]);
  });

  it("returns an empty-registration plugin record", () => {
    const result = synthesizeErrorResult("trivia", new Error("crons disabled"));
    assert.equal(result.name, "trivia");
    assert.deepEqual(result.instructions, []);
    assert.deepEqual(result.tools, []);
    assert.deepEqual(result.mcpServers, []);
    assert.equal(result.toolMappings.size, 0);
    assert.deepEqual(result.actionHandlers, []);
    assert.deepEqual(result.viewHandlers, []);
    assert.deepEqual(result.watchers, []);
  });

  it("attaches a dedicated MCP server scaffold under the plugin name", () => {
    const result = synthesizeErrorResult("trivia", new Error("any"));
    assert.equal(result.mcpServer.name, "trivia");
  });
});

describe("loadPlugins duplicate names", () => {
  const dataDir = "/data/plugins";
  let localPlugin: ReturnType<typeof vi.fn<ClackPlugin>>;
  let noticeDeps: {
    queueOwnerNotice: ReturnType<typeof vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>>;
    flushOwnerNotices: ReturnType<typeof vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>>;
  };

  beforeEach(() => {
    localPlugin = vi.fn<ClackPlugin>();
    noticeDeps = {
      queueOwnerNotice: vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>(),
      flushOwnerNotices: vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>().mockResolvedValue(undefined),
    };
    vi.mocked(triviaPlugin).mockClear();
    vi.mocked(importLocalPlugin).mockClear();
    vi.mocked(createClackSdk).mockImplementation((name) => ({
      sdk: stub<ClackSdk>({}),
      harvest: () => stub<PluginLoadResult>({ name, instructions: [], tools: [] }),
    }));
    vi.mocked(importLocalPlugin).mockResolvedValue(localPlugin);
    vi.mocked(resolveLocalPluginFolder).mockImplementation((absPath) => resolve(absPath, ".."));
    vi.mocked(scanLocalPluginFolder).mockReturnValue([]);
  });

  it("refuses a local plugin named like a loaded built-in and logs both sources", async () => {
    const errorSpy = vi.spyOn(logger, "error");
    const localEntry = "data/plugins/trivia/index.js";

    const { results } = await loadPlugins(["trivia", localEntry], undefined, dataDir, noticeDeps);

    assert.deepEqual(
      results.map((r) => r.name),
      ["trivia"],
    );
    assert.equal(vi.mocked(triviaPlugin).mock.calls.length, 1);
    assert.equal(vi.mocked(importLocalPlugin).mock.calls.length, 0);
    assert.equal(localPlugin.mock.calls.length, 0);
    assert.equal(errorSpy.mock.calls.length, 1);
    const message = String(errorSpy.mock.calls[0]?.[0]);
    assert.ok(message.includes('"trivia"'));
    assert.ok(message.includes('built-in plugin "trivia"'));
    assert.ok(message.includes(resolve(process.cwd(), localEntry)));
  });

  it("loads plugins with distinct names", async () => {
    const errorSpy = vi.spyOn(logger, "error");

    const { results } = await loadPlugins(
      ["trivia", "data/plugins/my-gifs/index.js"],
      undefined,
      dataDir,
      noticeDeps,
    );

    assert.deepEqual(
      results.map((r) => r.name),
      ["trivia", "my-gifs"],
    );
    assert.equal(vi.mocked(triviaPlugin).mock.calls.length, 1);
    assert.equal(localPlugin.mock.calls.length, 1);
    assert.equal(errorSpy.mock.calls.length, 0);
  });

  it("refuses a local plugin whose folder scan finds a violation", async () => {
    const errorSpy = vi.spyOn(logger, "error");
    const folder = resolve(process.cwd(), "data/plugins/bad");
    vi.mocked(scanLocalPluginFolder).mockReturnValue([
      { file: resolve(folder, "lib/run.js"), line: 3, rule: "builtin", detail: "child_process" },
    ]);

    const { results } = await loadPlugins(
      ["trivia", "data/plugins/bad/index.js"],
      undefined,
      dataDir,
      noticeDeps,
    );

    assert.deepEqual(
      results.map((r) => r.name),
      ["trivia"],
    );
    expect(scanLocalPluginFolder).toHaveBeenCalledWith(folder);
    assert.equal(vi.mocked(importLocalPlugin).mock.calls.length, 0);
    assert.equal(localPlugin.mock.calls.length, 0);
    assert.equal(errorSpy.mock.calls.length, 1);
    expect(noticeDeps.queueOwnerNotice).toHaveBeenCalledWith(
      {
        titleKey: "plugins.refused.dm_title",
        entryKey: "plugins.refused.dm_entry",
        footerKey: "plugins.refused.dm_footer",
      },
      { plugin: "bad", file: join("lib", "run.js"), line: 3, rule: "builtin" },
      "bad",
    );
    expect(noticeDeps.flushOwnerNotices).toHaveBeenCalledTimes(1);
  });

  it("refuses a local plugin whose folder name is not a plain name", async () => {
    const localEntry = "data/plugins/weather.v2/index.js";
    const refused = `local module "${resolve(process.cwd(), localEntry)}"`;

    const { results } = await loadPlugins(["trivia", localEntry], undefined, dataDir, noticeDeps);

    assert.deepEqual(
      results.map((r) => r.name),
      ["trivia"],
    );
    expect(scanLocalPluginFolder).not.toHaveBeenCalledWith(
      resolve(process.cwd(), "data/plugins/weather.v2"),
    );
    assert.equal(vi.mocked(importLocalPlugin).mock.calls.length, 0);
    expect(noticeDeps.queueOwnerNotice).toHaveBeenCalledWith(
      {
        titleKey: "plugins.bad_name.dm_title",
        entryKey: "plugins.bad_name.dm_entry",
        footerKey: "plugins.bad_name.dm_footer",
      },
      { plugin: "weather.v2", refused },
      `weather.v2:${refused}`,
    );
    expect(noticeDeps.flushOwnerNotices).toHaveBeenCalledTimes(1);
  });

  it("queues an owner notice naming a duplicate plugin and both sources", async () => {
    const localEntry = "data/plugins/trivia/index.js";
    const refused = `local module "${resolve(process.cwd(), localEntry)}"`;

    await loadPlugins(["trivia", localEntry], undefined, dataDir, noticeDeps);

    expect(noticeDeps.queueOwnerNotice).toHaveBeenCalledWith(
      {
        titleKey: "plugins.duplicate.dm_title",
        entryKey: "plugins.duplicate.dm_entry",
        footerKey: "plugins.duplicate.dm_footer",
      },
      { plugin: "trivia", existing: 'built-in plugin "trivia"', refused },
      `trivia:${refused}`,
    );
    expect(noticeDeps.flushOwnerNotices).toHaveBeenCalledTimes(1);
  });

  it("logs a warning and still resolves when flushing owner notices fails", async () => {
    const warnSpy = vi.spyOn(logger, "warn");
    noticeDeps.flushOwnerNotices.mockRejectedValue(new Error("slack down"));

    const { results } = await loadPlugins(
      ["trivia", "data/plugins/trivia/index.js"],
      undefined,
      dataDir,
      noticeDeps,
    );
    await expect(noticeDeps.flushOwnerNotices.mock.results[0].value).rejects.toThrow("slack down");
    await setImmediate();
    expect(warnSpy).toHaveBeenCalledWith(
      "Failed to notify the owner about refused plugins: slack down",
    );

    assert.deepEqual(
      results.map((r) => r.name),
      ["trivia"],
    );
  });
});
