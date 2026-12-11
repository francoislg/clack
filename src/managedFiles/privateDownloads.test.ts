import { join } from "node:path";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { logger } from "../logger.js";
import type { FileLedgerEntry } from "./ledger.js";
import { deletePrivateDownloads, type PrivateDownloadsDeps } from "./privateDownloads.js";

const DOWNLOADS = "/data/downloads";

let deps: { [K in keyof PrivateDownloadsDeps]: Mock<PrivateDownloadsDeps[K]> };

function entry(owner: string): FileLedgerEntry {
  return { root: "downloads", path: `${owner}/f.txt`, owner, createdAt: "2026-01-01T00:00:00Z" };
}

beforeEach(() => {
  deps = {
    downloadsDir: vi.fn<PrivateDownloadsDeps["downloadsDir"]>(() => DOWNLOADS),
    listDirNames: vi.fn<PrivateDownloadsDeps["listDirNames"]>(),
    removeDir: vi.fn<PrivateDownloadsDeps["removeDir"]>(async () => {}),
    updateLedger: vi.fn<PrivateDownloadsDeps["updateLedger"]>(async () => {}),
  };
});

describe("deletePrivateDownloads", () => {
  it("removes only the user's private folders and their ledger entries", async () => {
    deps.listDirNames.mockResolvedValue([
      "S1",
      "private+U1+S1",
      "private+U1+S2",
      "private+U10+S1",
      "plugin:x",
    ]);

    await expect(deletePrivateDownloads("U1", deps)).resolves.toBe(2);

    expect(deps.listDirNames).toHaveBeenCalledWith(DOWNLOADS);
    expect(deps.removeDir.mock.calls).toEqual([
      [join(DOWNLOADS, "private+U1+S1")],
      [join(DOWNLOADS, "private+U1+S2")],
    ]);
    expect(deps.updateLedger).toHaveBeenCalledTimes(1);
    const mutate = deps.updateLedger.mock.calls[0][0];
    const kept = mutate([entry("private+U1+S1"), entry("private+U10+S1"), entry("S1")]);
    expect(kept.map((e) => e.owner)).toEqual(["private+U10+S1", "S1"]);
  });

  it("keeps going when a folder cannot be removed", async () => {
    deps.listDirNames.mockResolvedValue(["private+U1+S1", "private+U1+S2"]);
    deps.removeDir.mockRejectedValueOnce(new Error("busy"));

    await expect(deletePrivateDownloads("U1", deps)).resolves.toBe(1);

    expect(deps.removeDir).toHaveBeenCalledTimes(2);
    expect(deps.removeDir).toHaveBeenLastCalledWith(join(DOWNLOADS, "private+U1+S2"));
    expect(deps.updateLedger).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("busy"));
  });

  it("removes nothing when no folder matches", async () => {
    deps.listDirNames.mockResolvedValue(["S1", "private+U10+S1"]);

    await expect(deletePrivateDownloads("U1", deps)).resolves.toBe(0);

    expect(deps.removeDir).not.toHaveBeenCalled();
  });
});
