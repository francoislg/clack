import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getStateDir } from "../config.js";
import { logger } from "../logger.js";
import type { ResilientStoreDeps } from "../state/resilientStore.js";
import {
  createPermissionStore,
  type PermissionStore,
  type StoredPermission,
} from "./permissionStore.js";

vi.mock("../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config.js")>()),
  getStateDir: vi.fn(),
}));

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const NOW = new Date("2026-10-26T12:00:00.000Z");

/** An entry as it may sit on disk, including keys the schema does not know. */
interface DiskEntry extends StoredPermission {
  futureKey?: number;
}

describe("permission store", () => {
  let readFile: ReturnType<typeof vi.fn<ResilientStoreDeps["readFile"]>>;
  let writeFile: ReturnType<typeof vi.fn<ResilientStoreDeps["writeFile"]>>;
  let fileExists: ReturnType<typeof vi.fn<ResilientStoreDeps["fileExists"]>>;
  let mkdir: ReturnType<typeof vi.fn<ResilientStoreDeps["mkdir"]>>;
  let store: PermissionStore;
  let path: string;
  let testIndex = 0;

  function seed(content: string): void {
    fileExists.mockResolvedValue(true);
    readFile.mockResolvedValue(content);
  }

  function seedEntries(entries: { [id: string]: DiskEntry }): void {
    seed(JSON.stringify({ entries }));
  }

  function written(): { [id: string]: StoredPermission } {
    const call = writeFile.mock.calls.at(-1);
    if (!call) throw new Error("nothing was written");
    expect(call[0]).toBe(path);
    const file: { entries: { [id: string]: StoredPermission } } = JSON.parse(call[1]);
    return file.entries;
  }

  beforeEach(() => {
    // A fresh, nonexistent directory per test: the resilient store's freeze is keyed by path, and a
    // corrupt-file snapshot (written with node:fs) must never land in the repository.
    testIndex += 1;
    const stateDir = `/nonexistent-clack-permission-store-test/state-${testIndex}`;
    path = resolve(stateDir, "connection-permissions.json");
    vi.mocked(getStateDir).mockReturnValue(stateDir);
    readFile = vi.fn<ResilientStoreDeps["readFile"]>();
    writeFile = vi.fn<ResilientStoreDeps["writeFile"]>().mockResolvedValue();
    fileExists = vi.fn<ResilientStoreDeps["fileExists"]>().mockResolvedValue(false);
    mkdir = vi.fn<ResilientStoreDeps["mkdir"]>().mockResolvedValue(undefined);
    store = createPermissionStore({ readFile, writeFile, fileExists, mkdir });
  });

  it("reads a missing file as no stored values", async () => {
    expect(await store.load()).toEqual({});
    expect(fileExists).toHaveBeenCalledWith(path);
  });

  it("round-trips a stored entry", async () => {
    expect(await store.saveChanges([{ id: "google:docs", value: "dev" }], "U1", NOW)).toBe(true);
    const content = writeFile.mock.calls[0]?.[1];
    if (content === undefined) throw new Error("nothing was written");

    const reader = createPermissionStore({ readFile, writeFile, fileExists, mkdir });
    seed(content);
    expect(await reader.load()).toEqual({
      "google:docs": { value: "dev", setBy: "U1", setAt: NOW.toISOString() },
    });
  });

  it("loads an entry with an unknown extra key and with toolOverrides", async () => {
    seedEntries({
      "google:docs": {
        value: { minRole: "member" },
        toolOverrides: { read_doc: "admin" },
        setBy: "U1",
        setAt: "2026-10-01T00:00:00.000Z",
        futureKey: 42,
      },
    });
    const loaded = await store.load();
    expect(loaded["google:docs"]).toMatchObject({
      value: { minRole: "member" },
      toolOverrides: { read_doc: "admin" },
      setBy: "U1",
      setAt: "2026-10-01T00:00:00.000Z",
    });
  });

  it("sets a value with setBy and setAt from the passed time", async () => {
    expect(await store.saveChanges([{ id: "google:calendar", value: true }], "U2", NOW)).toBe(true);
    expect(written()).toEqual({
      "google:calendar": { value: true, setBy: "U2", setAt: NOW.toISOString() },
    });
  });

  it("removes an id whose change value is undefined and keeps the others", async () => {
    seedEntries({
      "google:docs": { value: "dev", setBy: "U1", setAt: "2026-10-01T00:00:00.000Z" },
      "google:calendar": { value: true, setBy: "U1", setAt: "2026-10-01T00:00:00.000Z" },
    });
    await store.saveChanges([{ id: "google:docs", value: undefined }], "U2", NOW);
    expect(written()).toEqual({
      "google:calendar": { value: true, setBy: "U1", setAt: "2026-10-01T00:00:00.000Z" },
    });
  });

  it("keeps an id's toolOverrides when setting its value", async () => {
    seedEntries({
      "google:docs": {
        value: "dev",
        toolOverrides: { read_doc: "admin" },
        setBy: "U1",
        setAt: "2026-10-01T00:00:00.000Z",
      },
    });
    await store.saveChanges([{ id: "google:docs", value: "member" }], "U2", NOW);
    expect(written()).toEqual({
      "google:docs": {
        value: "member",
        toolOverrides: { read_doc: "admin" },
        setBy: "U2",
        setAt: NOW.toISOString(),
      },
    });
  });

  it("writes several changes in one write", async () => {
    seedEntries({ "google:docs": { value: "dev" } });
    await store.saveChanges(
      [
        { id: "google:docs", value: undefined },
        { id: "google:calendar", value: true },
        { id: "google:gmail", value: "admin" },
      ],
      "U3",
      NOW,
    );
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(written()).toEqual({
      "google:calendar": { value: true, setBy: "U3", setAt: NOW.toISOString() },
      "google:gmail": { value: "admin", setBy: "U3", setAt: NOW.toISOString() },
    });
  });

  it("reads a file that is not valid JSON as no stored values without overwriting it", async () => {
    seed("{ not json");
    expect(await store.load()).toEqual({});
    expect(writeFile).not.toHaveBeenCalledWith(path, expect.anything());
  });

  it("reads a failing store as no stored values and warns", async () => {
    fileExists.mockRejectedValue(new Error("disk gone"));
    expect(await store.load()).toEqual({});
    expect(logger.warn).toHaveBeenCalledWith(
      "[connections] Could not read connection permissions: disk gone",
    );
  });

  it("returns false and warns when the write fails", async () => {
    writeFile.mockRejectedValue(new Error("disk full"));
    expect(await store.saveChanges([{ id: "google:docs", value: "dev" }], "U1", NOW)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      "[connections] Could not save connection permissions: disk full",
    );
  });

  it("persists both of two concurrent saves", async () => {
    // Each read returns what the last write stored, like the real file.
    readFile.mockImplementation(async () => {
      const content = writeFile.mock.calls.at(-1)?.[1];
      return content ?? JSON.stringify({ entries: {} });
    });
    fileExists.mockResolvedValue(true);

    const first = store.saveChanges([{ id: "google:docs", value: "dev" }], "U1", NOW);
    const second = store.saveChanges([{ id: "google:calendar", value: true }], "U2", NOW);
    expect(await Promise.all([first, second])).toEqual([true, true]);

    expect(Object.keys(written()).sort()).toEqual(["google:calendar", "google:docs"]);
  });
});
