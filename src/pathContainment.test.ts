import { describe, expect, it, vi } from "vitest";
import {
  canonicalize,
  canonicalizeSync,
  isPathInside,
  isPathInsideSync,
  isWithinOrEqual,
  pathsOverlap,
  type ContainmentDeps,
  type SyncContainmentDeps,
} from "./pathContainment.js";

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

function identityDeps(): ContainmentDeps {
  return { realpath: vi.fn<ContainmentDeps["realpath"]>(async (p) => p) };
}

describe("isWithinOrEqual", () => {
  it("accepts a child and the path itself", () => {
    expect(isWithinOrEqual("/x/secure/a", "/x/secure")).toBe(true);
    expect(isWithinOrEqual("/x/secure", "/x/secure")).toBe(true);
  });

  it("rejects a sibling sharing a name prefix and a parent", () => {
    expect(isWithinOrEqual("/x/secure-backup", "/x/secure")).toBe(false);
    expect(isWithinOrEqual("/x", "/x/secure")).toBe(false);
  });
});

describe("isPathInside", () => {
  it("is true for a path inside the root", async () => {
    expect(await isPathInside("/x/secure/a/b", "/x/secure", identityDeps())).toBe(true);
  });

  it("is true for the root itself", async () => {
    expect(await isPathInside("/x/secure", "/x/secure", identityDeps())).toBe(true);
  });

  it("is false for a sibling sharing a name prefix", async () => {
    expect(await isPathInside("/x/secure-backup", "/x/secure", identityDeps())).toBe(false);
  });

  it("is false for the root's parent", async () => {
    expect(await isPathInside("/x", "/x/secure", identityDeps())).toBe(false);
  });

  it("resolves a symlinked root before comparing", async () => {
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async (p) =>
      p.startsWith("/var/x") ? `/private${p}` : p,
    );
    expect(await isPathInside("/private/var/x/a", "/var/x", { realpath })).toBe(true);
    expect(realpath).toHaveBeenCalledWith("/var/x");
  });
});

describe("isPathInsideSync", () => {
  it("compares the canonicalized paths", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) =>
      p.startsWith("/var/x") ? `/private${p}` : p,
    );
    expect(isPathInsideSync("/private/var/x/a", "/var/x", { realpathSync })).toBe(true);
    expect(isPathInsideSync("/x/secure-backup", "/x/secure", { realpathSync })).toBe(false);
    expect(realpathSync).toHaveBeenCalledWith("/var/x");
  });
});

describe("canonicalize", () => {
  it("resolves a missing file through its nearest existing ancestor", async () => {
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async (p) => {
      if (p === "/var/x") return "/private/var/x";
      throw enoent();
    });
    expect(await canonicalize("/var/x/new/file.txt", { realpath })).toBe(
      "/private/var/x/new/file.txt",
    );
    expect(realpath).toHaveBeenCalledWith("/var/x/new/file.txt");
    expect(realpath).toHaveBeenCalledWith("/var/x/new");
    expect(realpath).toHaveBeenCalledWith("/var/x");
  });

  it("rethrows an error other than a missing path", async () => {
    const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async () => {
      throw denied;
    });
    await expect(canonicalize("/x/a", { realpath })).rejects.toBe(denied);
  });

  it("rethrows once the walk reaches the filesystem root with a persistent ENOENT", async () => {
    const missing = enoent();
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async () => {
      throw missing;
    });
    await expect(canonicalize("/x/a", { realpath })).rejects.toBe(missing);
    expect(realpath.mock.calls.map(([p]) => p)).toEqual(["/x/a", "/x", "/"]);
  });
});

describe("canonicalizeSync", () => {
  it("returns the realpath of an existing path", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) => `/real${p}`);
    expect(canonicalizeSync("/x/a", { realpathSync })).toBe("/real/x/a");
    expect(realpathSync).toHaveBeenCalledTimes(1);
    expect(realpathSync).toHaveBeenCalledWith("/x/a");
  });

  it("resolves a missing tail through its nearest existing ancestor", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) => {
      if (p === "/x") return "/x";
      throw enoent();
    });
    expect(canonicalizeSync("/x/new/file.txt", { realpathSync })).toBe("/x/new/file.txt");
    expect(realpathSync).toHaveBeenCalledWith("/x/new/file.txt");
    expect(realpathSync).toHaveBeenCalledWith("/x/new");
    expect(realpathSync).toHaveBeenCalledWith("/x");
  });

  it("follows a symlinked parent of a missing file", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) => {
      if (p === "/var/x") return "/private/var/x";
      throw enoent();
    });
    expect(canonicalizeSync("/var/x/file.txt", { realpathSync })).toBe("/private/var/x/file.txt");
  });

  it("rethrows an error other than a missing path", () => {
    const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>(() => {
      throw denied;
    });
    expect(() => canonicalizeSync("/x/a", { realpathSync })).toThrow(denied);
  });

  it("rethrows once the walk reaches the filesystem root with a persistent ENOENT", () => {
    const missing = enoent();
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>(() => {
      throw missing;
    });
    expect(() => canonicalizeSync("/x/a", { realpathSync })).toThrow(missing);
    expect(realpathSync.mock.calls.map(([p]) => p)).toEqual(["/x/a", "/x", "/"]);
  });
});

describe("pathsOverlap", () => {
  it("is true in both directions when one contains the other", async () => {
    expect(await pathsOverlap("/x/secure/a", "/x/secure", identityDeps())).toBe(true);
    expect(await pathsOverlap("/x/secure", "/x/secure/a", identityDeps())).toBe(true);
  });

  it("is false for siblings sharing a name prefix", async () => {
    expect(await pathsOverlap("/x/secure-backup", "/x/secure", identityDeps())).toBe(false);
  });
});
