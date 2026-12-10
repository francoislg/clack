import { join, relative, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalize,
  canonicalizeSync,
  isPathInside,
  isPathInsideSync,
  hasPathSeparator,
  isWithinOrEqual,
  looksLikePath,
  pathSegments,
  pathsOverlap,
  samePath,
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

describe("samePath", () => {
  it("matches a path with itself and its unnormalized form", () => {
    expect(samePath("/x/secure", "/x/secure")).toBe(true);
    expect(samePath("/x/secure", "/x/a/../secure/")).toBe(true);
    expect(samePath("/x/secure", "/x/secure-backup")).toBe(false);
  });

  it.runIf(process.platform === "win32")("ignores case and separator style on Windows", () => {
    expect(samePath("E:\\Clack\\data\\config.json", "e:/clack/DATA/Config.json")).toBe(true);
  });
});

describe("pathSegments", () => {
  it("splits POSIX and Windows paths", () => {
    expect(pathSegments("/a/b/c.ts")).toEqual(["a", "b", "c.ts"]);
    expect(pathSegments("E:\\a\\b\\c.ts")).toEqual(["E:", "a", "b", "c.ts"]);
    expect(pathSegments("a\\b/c")).toEqual(["a", "b", "c"]);
  });
});

describe("hasPathSeparator", () => {
  it("finds either separator", () => {
    expect(hasPathSeparator("a/b")).toBe(true);
    expect(hasPathSeparator("a\\b")).toBe(true);
    expect(hasPathSeparator("ab")).toBe(false);
  });
});

describe("looksLikePath", () => {
  it.each(["~", "~/x", "./x", "../x", "a/b", "a\\b", "E:\\x", "c:"])("treats %s as a path", (v) => {
    expect(looksLikePath(v)).toBe(true);
  });

  it("treats a bare name as a name", () => {
    expect(looksLikePath("node")).toBe(false);
  });
});

const ROOT = resolve("/");
const X = resolve("/x");
const X_A = resolve("/x/a");
const X_SECURE = resolve("/x/secure");
const X_SECURE_A = resolve("/x/secure/a");
const X_SECURE_A_B = resolve("/x/secure/a/b");
const X_SECURE_BACKUP = resolve("/x/secure-backup");
const VAR_X = resolve("/var/x");
const PRIVATE_VAR_X = resolve("/private/var/x");
const REAL = resolve("/real");

/** Maps a path under `/var/x` to its `/private/var/x` twin, the way a macOS symlinked root resolves. */
function privateVar(p: string): string {
  return p.startsWith(VAR_X) ? PRIVATE_VAR_X + p.slice(VAR_X.length) : p;
}

describe("isPathInside", () => {
  it("is true for a path inside the root", async () => {
    expect(await isPathInside(X_SECURE_A_B, X_SECURE, identityDeps())).toBe(true);
  });

  it("is true for the root itself", async () => {
    expect(await isPathInside(X_SECURE, X_SECURE, identityDeps())).toBe(true);
  });

  it("is false for a sibling sharing a name prefix", async () => {
    expect(await isPathInside(X_SECURE_BACKUP, X_SECURE, identityDeps())).toBe(false);
  });

  it("is false for the root's parent", async () => {
    expect(await isPathInside(X, X_SECURE, identityDeps())).toBe(false);
  });

  it("resolves a symlinked root before comparing", async () => {
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async (p) => privateVar(p));
    expect(await isPathInside(join(PRIVATE_VAR_X, "a"), VAR_X, { realpath })).toBe(true);
    expect(realpath).toHaveBeenCalledWith(VAR_X);
  });
});

describe("isPathInsideSync", () => {
  it("compares the canonicalized paths", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) => privateVar(p));
    expect(isPathInsideSync(join(PRIVATE_VAR_X, "a"), VAR_X, { realpathSync })).toBe(true);
    expect(isPathInsideSync(X_SECURE_BACKUP, X_SECURE, { realpathSync })).toBe(false);
    expect(realpathSync).toHaveBeenCalledWith(VAR_X);
  });
});

describe("canonicalize", () => {
  it("resolves a missing file through its nearest existing ancestor", async () => {
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async (p) => {
      if (p === VAR_X) return PRIVATE_VAR_X;
      throw enoent();
    });
    expect(await canonicalize(join(VAR_X, "new", "file.txt"), { realpath })).toBe(
      join(PRIVATE_VAR_X, "new", "file.txt"),
    );
    expect(realpath).toHaveBeenCalledWith(join(VAR_X, "new", "file.txt"));
    expect(realpath).toHaveBeenCalledWith(join(VAR_X, "new"));
    expect(realpath).toHaveBeenCalledWith(VAR_X);
  });

  it("rethrows an error other than a missing path", async () => {
    const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async () => {
      throw denied;
    });
    await expect(canonicalize(X_A, { realpath })).rejects.toBe(denied);
  });

  it("rethrows once the walk reaches the filesystem root with a persistent ENOENT", async () => {
    const missing = enoent();
    const realpath = vi.fn<ContainmentDeps["realpath"]>(async () => {
      throw missing;
    });
    await expect(canonicalize(X_A, { realpath })).rejects.toBe(missing);
    expect(realpath.mock.calls.map(([p]) => p)).toEqual([X_A, X, ROOT]);
  });
});

describe("canonicalizeSync", () => {
  it("returns the realpath of an existing path", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) =>
      join(REAL, relative(ROOT, p)),
    );
    expect(canonicalizeSync(X_A, { realpathSync })).toBe(join(REAL, "x", "a"));
    expect(realpathSync).toHaveBeenCalledTimes(1);
    expect(realpathSync).toHaveBeenCalledWith(X_A);
  });

  it("resolves a missing tail through its nearest existing ancestor", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) => {
      if (p === X) return X;
      throw enoent();
    });
    expect(canonicalizeSync(join(X, "new", "file.txt"), { realpathSync })).toBe(
      join(X, "new", "file.txt"),
    );
    expect(realpathSync).toHaveBeenCalledWith(join(X, "new", "file.txt"));
    expect(realpathSync).toHaveBeenCalledWith(join(X, "new"));
    expect(realpathSync).toHaveBeenCalledWith(X);
  });

  it("follows a symlinked parent of a missing file", () => {
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>((p) => {
      if (p === VAR_X) return PRIVATE_VAR_X;
      throw enoent();
    });
    expect(canonicalizeSync(join(VAR_X, "file.txt"), { realpathSync })).toBe(
      join(PRIVATE_VAR_X, "file.txt"),
    );
  });

  it("rethrows an error other than a missing path", () => {
    const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>(() => {
      throw denied;
    });
    expect(() => canonicalizeSync(X_A, { realpathSync })).toThrow(denied);
  });

  it("rethrows once the walk reaches the filesystem root with a persistent ENOENT", () => {
    const missing = enoent();
    const realpathSync = vi.fn<SyncContainmentDeps["realpathSync"]>(() => {
      throw missing;
    });
    expect(() => canonicalizeSync(X_A, { realpathSync })).toThrow(missing);
    expect(realpathSync.mock.calls.map(([p]) => p)).toEqual([X_A, X, ROOT]);
  });
});

describe("pathsOverlap", () => {
  it("is true in both directions when one contains the other", async () => {
    expect(await pathsOverlap(X_SECURE_A, X_SECURE, identityDeps())).toBe(true);
    expect(await pathsOverlap(X_SECURE, X_SECURE_A, identityDeps())).toBe(true);
  });

  it("is false for siblings sharing a name prefix", async () => {
    expect(await pathsOverlap(X_SECURE_BACKUP, X_SECURE, identityDeps())).toBe(false);
  });
});
