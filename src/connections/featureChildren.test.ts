import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getStateDir } from "../config.js";
import { logger } from "../logger.js";
import type { ResilientStoreDeps } from "../state/resilientStore.js";
import {
  createFeatureChildrenStore,
  type FeatureChildrenEntry,
  type FeatureChildrenStore,
} from "./featureChildren.js";

vi.mock("../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config.js")>()),
  getStateDir: vi.fn(),
}));

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const NOW = new Date("2026-01-02T03:04:05Z");

const ACCOUNTS = { key: "accounts", label: "Accounts", description: "Accounts tools" };

describe("feature children store", () => {
  let readFile: ReturnType<typeof vi.fn<ResilientStoreDeps["readFile"]>>;
  let writeFile: ReturnType<typeof vi.fn<ResilientStoreDeps["writeFile"]>>;
  let fileExists: ReturnType<typeof vi.fn<ResilientStoreDeps["fileExists"]>>;
  let mkdir: ReturnType<typeof vi.fn<ResilientStoreDeps["mkdir"]>>;
  let store: FeatureChildrenStore;
  let path: string;
  let testIndex = 0;

  function seed(content: string): void {
    fileExists.mockResolvedValue(true);
    readFile.mockResolvedValue(content);
  }

  function written(): { [id: string]: FeatureChildrenEntry } {
    const call = writeFile.mock.calls.at(-1);
    if (!call) throw new Error("nothing was written");
    expect(call[0]).toBe(path);
    const file: { entries: { [id: string]: FeatureChildrenEntry } } = JSON.parse(call[1]);
    return file.entries;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // A fresh, nonexistent directory per test: the resilient store's freeze is keyed by path, and a
    // corrupt-file snapshot (written with node:fs) must never land in the repository.
    testIndex += 1;
    const stateDir = `/nonexistent-clack-feature-children-test/state-${testIndex}`;
    path = resolve(stateDir, "connection-feature-children.json");
    vi.mocked(getStateDir).mockReturnValue(stateDir);
    readFile = vi.fn<ResilientStoreDeps["readFile"]>();
    writeFile = vi.fn<ResilientStoreDeps["writeFile"]>().mockResolvedValue();
    fileExists = vi.fn<ResilientStoreDeps["fileExists"]>().mockResolvedValue(false);
    mkdir = vi.fn<ResilientStoreDeps["mkdir"]>().mockResolvedValue(undefined);
    store = createFeatureChildrenStore({ readFile, writeFile, fileExists, mkdir });
  });

  it("reads a file that is not valid JSON as no children, logs it, and leaves the file alone", async () => {
    seed("{ not json");
    expect(await store.getChildren("acme:workspace")).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(`unreadable file ${path}`),
      expect.anything(),
    );
    expect(writeFile).not.toHaveBeenCalledWith(path, expect.anything());
  });

  it("drops an entry with a bad child key and keeps the good entry of another feature", async () => {
    seed(
      JSON.stringify({
        entries: {
          "acme:broken": {
            children: [{ key: "Bad Key", label: "Bad", description: "" }],
            discoveredAt: "2026-01-01T00:00:00.000Z",
          },
          "acme:workspace": { children: [ACCOUNTS], discoveredAt: "2026-01-01T00:00:00.000Z" },
        },
      }),
    );
    expect(await store.getChildren("acme:broken")).toEqual([]);
    expect(await store.getChildren("acme:workspace")).toEqual([ACCOUNTS]);
  });

  it("writes a feature's children with discoveredAt and keeps other features' entries", async () => {
    const other = {
      children: [{ key: "billing", label: "Billing", description: "Billing tools" }],
      discoveredAt: "2026-01-01T00:00:00.000Z",
    };
    seed(JSON.stringify({ entries: { "acme:other": other } }));
    expect(await store.setChildren("acme:workspace", [ACCOUNTS], NOW)).toBe(true);
    expect(written()).toEqual({
      "acme:other": other,
      "acme:workspace": { children: [ACCOUNTS], discoveredAt: "2026-01-02T03:04:05.000Z" },
    });
  });

  it("returns a write on the next read without reading the file again", async () => {
    seed(JSON.stringify({ entries: {} }));
    await store.setChildren("acme:workspace", [ACCOUNTS], NOW);
    expect(await store.getChildren("acme:workspace")).toEqual([ACCOUNTS]);
    expect(readFile).toHaveBeenCalledTimes(1);
  });
});
