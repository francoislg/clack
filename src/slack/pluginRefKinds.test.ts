import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPluginRefKinds,
  listPluginRefKinds,
  registerPluginRefKind,
  resetPluginRefKindsForTesting,
  type PluginRefKindSpec,
} from "./pluginRefKinds.js";

const DOC: PluginRefKindSpec = {
  key: "doc",
  pattern: /https:\/\/docs\.example\.com\/d\/([\w-]+)/,
  reader: "read_doc",
  mustOpen: true,
};

describe("registerPluginRefKind", () => {
  let ownsTool: ReturnType<typeof vi.fn<(toolName: string) => boolean>>;

  beforeEach(() => {
    resetPluginRefKindsForTesting();
    ownsTool = vi.fn<(toolName: string) => boolean>().mockReturnValue(true);
  });

  it("registers a kind under <plugin>:<key>", () => {
    expect(registerPluginRefKind("google", DOC, ownsTool)).toEqual({ ok: true });
    expect(ownsTool).toHaveBeenCalledWith("read_doc");
    expect(listPluginRefKinds()).toEqual([
      expect.objectContaining({ id: "google:doc", pluginName: "google", reader: "read_doc" }),
    ]);
  });

  it("drops the global flag from the stored pattern", () => {
    registerPluginRefKind("google", { ...DOC, pattern: /x\/(\d+)/g }, ownsTool);
    expect(listPluginRefKinds()[0].pattern.flags).toBe("");
  });

  it("refuses a duplicate kind id", () => {
    registerPluginRefKind("google", DOC, ownsTool);
    const result = registerPluginRefKind("google", DOC, ownsTool);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("already registered") });
    expect(listPluginRefKinds()).toHaveLength(1);
  });

  it("allows the same key from another plugin", () => {
    registerPluginRefKind("google", DOC, ownsTool);
    expect(registerPluginRefKind("other", DOC, ownsTool)).toEqual({ ok: true });
  });

  it("refuses a key naming a core kind", () => {
    const result = registerPluginRefKind("google", { ...DOC, key: "canvas" }, ownsTool);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("core reference kind") });
    expect(listPluginRefKinds()).toEqual([]);
  });

  it("refuses a pattern with no capture group", () => {
    const result = registerPluginRefKind("google", { ...DOC, pattern: /docs\/\w+/ }, ownsTool);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("has 0") });
  });

  it("refuses a pattern with two capture groups", () => {
    const result = registerPluginRefKind(
      "google",
      { ...DOC, pattern: /docs\/(\w+)\/(\w+)/ },
      ownsTool,
    );
    expect(result).toEqual({ ok: false, error: expect.stringContaining("has 2") });
  });

  it("does not count non-capturing groups", () => {
    const result = registerPluginRefKind(
      "google",
      { ...DOC, pattern: /(?:docs|sheets)\/(\w+)/ },
      ownsTool,
    );
    expect(result).toEqual({ ok: true });
  });

  it("refuses a reader the plugin does not own", () => {
    ownsTool.mockReturnValue(false);
    const result = registerPluginRefKind("google", DOC, ownsTool);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("read_doc") });
    expect(listPluginRefKinds()).toEqual([]);
  });
});

describe("clearPluginRefKinds", () => {
  beforeEach(() => {
    resetPluginRefKindsForTesting();
  });

  it("drops only the named plugin's kinds", () => {
    const ownsTool = vi.fn<(toolName: string) => boolean>().mockReturnValue(true);
    registerPluginRefKind("google", DOC, ownsTool);
    registerPluginRefKind("other", DOC, ownsTool);
    clearPluginRefKinds("google");
    expect(listPluginRefKinds().map((kind) => kind.id)).toEqual(["other:doc"]);
  });
});
