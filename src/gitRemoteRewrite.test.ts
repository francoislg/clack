import { beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from "vitest";
import { logger } from "./logger.js";
import {
  rewriteCredentialedOrigins,
  stripUrlCredentials,
  type GitRemoteRewriteDeps,
} from "./gitRemoteRewrite.js";

vi.mock("./config.js", () => ({
  getRepositoriesDir: () => "/data/repositories",
  getWorktreesDir: () => "/data/worktrees",
}));

vi.mock("./repositories.js", () => ({ getGitInstance: vi.fn() }));

const TOKEN = "ghs_secret123";
const CREDENTIALED = `https://x-access-token:${TOKEN}@github.com/o/r.git`;
const TOKEN_FREE = "https://github.com/o/r.git";

describe("stripUrlCredentials", () => {
  it("removes user and token", () => {
    expect(stripUrlCredentials("https://x-access-token:ghs_abc@github.com/o/r.git")).toBe(
      "https://github.com/o/r.git",
    );
  });

  it("removes a bare token", () => {
    expect(stripUrlCredentials("https://ghs_abc@github.com/o/r")).toBe("https://github.com/o/r");
  });

  it("returns null for a token-free URL", () => {
    expect(stripUrlCredentials("https://github.com/o/r.git")).toBeNull();
  });

  it("returns null for an ssh URL", () => {
    expect(stripUrlCredentials("git@github.com:o/r.git")).toBeNull();
  });
});

describe("rewriteCredentialedOrigins", () => {
  let deps: {
    listDirs: Mock<GitRemoteRewriteDeps["listDirs"]>;
    hasGitEntry: Mock<GitRemoteRewriteDeps["hasGitEntry"]>;
    getOriginUrl: Mock<GitRemoteRewriteDeps["getOriginUrl"]>;
    setOriginUrl: Mock<GitRemoteRewriteDeps["setOriginUrl"]>;
  };
  let info: MockInstance<typeof logger.info>;
  let warn: MockInstance<typeof logger.warn>;

  function layout(dirs: Record<string, string[]>): void {
    deps.listDirs.mockImplementation(async (path) => dirs[path] ?? []);
  }

  beforeEach(() => {
    deps = {
      listDirs: vi.fn<GitRemoteRewriteDeps["listDirs"]>().mockResolvedValue([]),
      hasGitEntry: vi.fn<GitRemoteRewriteDeps["hasGitEntry"]>().mockResolvedValue(true),
      getOriginUrl: vi.fn<GitRemoteRewriteDeps["getOriginUrl"]>().mockResolvedValue(null),
      setOriginUrl: vi.fn<GitRemoteRewriteDeps["setOriginUrl"]>().mockResolvedValue(undefined),
    };
    info = vi.spyOn(logger, "info").mockImplementation(() => {});
    warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  it("rewrites a credentialed clone to the token-free URL", async () => {
    layout({ "/data/repositories": ["/data/repositories/r"] });
    deps.getOriginUrl.mockResolvedValue(CREDENTIALED);

    await rewriteCredentialedOrigins(deps);

    expect(deps.getOriginUrl).toHaveBeenCalledWith("/data/repositories/r");
    expect(deps.setOriginUrl).toHaveBeenCalledWith("/data/repositories/r", TOKEN_FREE);
    expect(info).toHaveBeenCalledWith(
      "Rewrote credentialed origin to token-free form: /data/repositories/r",
    );
  });

  it("leaves a token-free clone alone", async () => {
    layout({ "/data/repositories": ["/data/repositories/r"] });
    deps.getOriginUrl.mockResolvedValue(TOKEN_FREE);

    await rewriteCredentialedOrigins(deps);

    expect(deps.setOriginUrl).not.toHaveBeenCalled();
  });

  it("visits worktree folders two levels deep", async () => {
    layout({
      "/data/worktrees": ["/data/worktrees/r"],
      "/data/worktrees/r": ["/data/worktrees/r/worker-1"],
    });
    deps.getOriginUrl.mockResolvedValue(CREDENTIALED);

    await rewriteCredentialedOrigins(deps);

    expect(deps.getOriginUrl).toHaveBeenCalledTimes(1);
    expect(deps.setOriginUrl).toHaveBeenCalledWith("/data/worktrees/r/worker-1", TOKEN_FREE);
  });

  it("skips a folder without a .git entry", async () => {
    layout({ "/data/repositories": ["/data/repositories/plain"] });
    deps.hasGitEntry.mockResolvedValue(false);

    await rewriteCredentialedOrigins(deps);

    expect(deps.hasGitEntry).toHaveBeenCalledWith("/data/repositories/plain");
    expect(deps.getOriginUrl).not.toHaveBeenCalled();
  });

  it("warns about a failing folder and still processes the others", async () => {
    layout({ "/data/repositories": ["/data/repositories/bad", "/data/repositories/good"] });
    deps.getOriginUrl.mockImplementation(async (path) => {
      if (path === "/data/repositories/bad") throw new Error("git exploded");
      return CREDENTIALED;
    });

    await expect(rewriteCredentialedOrigins(deps)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("/data/repositories/bad");
    expect(String(warn.mock.calls[0]?.[0])).toContain("git exploded");
    expect(deps.setOriginUrl).toHaveBeenCalledWith("/data/repositories/good", TOKEN_FREE);
  });

  it("warns about a folder whose git entry check fails and still rewrites the others", async () => {
    layout({ "/data/repositories": ["/data/repositories/bad", "/data/repositories/good"] });
    deps.hasGitEntry.mockImplementation(async (path) => {
      if (path === "/data/repositories/bad") throw new Error("EACCES");
      return true;
    });
    deps.getOriginUrl.mockResolvedValue(CREDENTIALED);

    await rewriteCredentialedOrigins(deps);

    expect(warn).toHaveBeenCalledWith(
      "Failed to check /data/repositories/bad for a git entry: EACCES",
    );
    expect(deps.getOriginUrl).toHaveBeenCalledTimes(1);
    expect(deps.setOriginUrl).toHaveBeenCalledWith("/data/repositories/good", TOKEN_FREE);
  });

  it("never logs the old URL or the token", async () => {
    layout({ "/data/repositories": ["/data/repositories/a", "/data/repositories/b"] });
    deps.getOriginUrl.mockResolvedValue(CREDENTIALED);
    deps.setOriginUrl.mockImplementation(async (path) => {
      if (path === "/data/repositories/b") throw new Error("set-url failed");
    });

    await rewriteCredentialedOrigins(deps);

    const logged = JSON.stringify([...info.mock.calls, ...warn.mock.calls]);
    expect(info).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(logged).not.toContain(CREDENTIALED);
    expect(logged).not.toContain(TOKEN);
  });
});
