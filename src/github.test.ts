import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createAppAuth } from "@octokit/auth-app";
import {
  clearGitHubTokenCache,
  getAuthenticatedCloneUrl,
  getInstallationToken,
  getRepoScopedToken,
  gitHubCredentialsExist,
  loadGitHubCredentials,
  parseRepoUrl,
  scopePermissions,
} from "./github.js";
import { registerSecret } from "./secretRedaction.js";
import { stub } from "./testStubs.js";

vi.mock("node:fs", () => ({ existsSync: vi.fn(), readFileSync: vi.fn() }));
vi.mock(import("./secureDir.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthDirSync: () => "/secure/auth",
}));
vi.mock("./secretRedaction.js", () => ({ registerSecret: vi.fn() }));
vi.mock("@octokit/auth-app", () => ({ createAppAuth: vi.fn() }));

function withFiles(files: Record<string, string>): void {
  vi.mocked(existsSync).mockImplementation((p) => String(p) in files);
  vi.mocked(readFileSync).mockImplementation((p) => files[String(p)] ?? "");
}

describe("gitHubCredentialsExist", () => {
  it("checks github.json in the credentials directory", () => {
    withFiles({ "/secure/auth/github.json": "{}" });

    assert.equal(gitHubCredentialsExist(), true);
    assert.deepEqual(vi.mocked(existsSync).mock.calls, [["/secure/auth/github.json"]]);
  });

  it("is false when the credentials directory has no github.json", () => {
    withFiles({});

    assert.equal(gitHubCredentialsExist(), false);
  });
});

describe("loadGitHubCredentials", () => {
  const auth = { appId: "1", installationId: "2" };

  it("defaults the private key to github-app.pem in the credentials directory", () => {
    withFiles({
      "/secure/auth/github.json": JSON.stringify(auth),
      "/secure/auth/github-app.pem": "pem",
    });

    assert.equal(loadGitHubCredentials().privateKeyPath, "/secure/auth/github-app.pem");
  });

  it("resolves a relative configured private key path against the working directory", () => {
    const keyPath = resolve(process.cwd(), "keys/app.pem");
    withFiles({
      "/secure/auth/github.json": JSON.stringify({ ...auth, privateKeyPath: "keys/app.pem" }),
      [keyPath]: "pem",
    });

    assert.equal(loadGitHubCredentials().privateKeyPath, keyPath);
  });

  it("defaults the private key when the configured path is not a string", () => {
    withFiles({
      "/secure/auth/github.json": JSON.stringify({ ...auth, privateKeyPath: 42 }),
      "/secure/auth/github-app.pem": "pem",
    });

    assert.equal(loadGitHubCredentials().privateKeyPath, "/secure/auth/github-app.pem");
  });

  it("names the credentials directory when github.json is missing", () => {
    withFiles({});

    assert.throws(
      () => loadGitHubCredentials(),
      (error: Error) =>
        error.message.includes("/secure/auth/github.json") &&
        error.message.includes("<CLACK_SECURE_DIR>/auth") &&
        !error.message.includes("data/auth"),
    );
  });
});

describe("getInstallationToken", () => {
  it("registers the minted token as a secret", async () => {
    withFiles({
      "/secure/auth/github.json": JSON.stringify({ appId: "1", installationId: "2" }),
      "/secure/auth/github-app.pem": "pem",
    });
    loadGitHubCredentials();
    clearGitHubTokenCache();
    const auth = vi.fn(async () => ({
      token: "ghs_mintedInstallationToken",
      expiresAt: "2099-01-01T00:00:00Z",
    }));
    vi.mocked(createAppAuth).mockReturnValue(stub<ReturnType<typeof createAppAuth>>(auth));

    const result = await getInstallationToken();

    assert.equal(result.token, "ghs_mintedInstallationToken");
    assert.deepEqual(vi.mocked(registerSecret).mock.calls, [["ghs_mintedInstallationToken"]]);
  });
});

describe("scopePermissions", () => {
  it("drops the keys the installation was not granted", () => {
    assert.deepEqual(
      scopePermissions({ contents: "write", workflows: "write" }, { contents: "write" }),
      { contents: "write" },
    );
  });

  it("lowers a requested write to read when only read was granted", () => {
    assert.deepEqual(scopePermissions({ contents: "write" }, { contents: "read" }), {
      contents: "read",
    });
  });

  it("keeps the requested level when the grant is higher", () => {
    assert.deepEqual(scopePermissions({ checks: "read" }, { checks: "write" }), {
      checks: "read",
    });
  });
});

describe("getRepoScopedToken", () => {
  const granted = {
    contents: "write",
    pull_requests: "write",
    checks: "write",
    metadata: "read",
    issues: "write",
  };

  function programAuth(expiresAt = "2099-01-01T00:00:00Z") {
    withFiles({
      "/secure/auth/github.json": JSON.stringify({ appId: "1", installationId: "2" }),
      "/secure/auth/github-app.pem": "pem",
    });
    loadGitHubCredentials();
    clearGitHubTokenCache();
    let n = 0;
    const auth = vi.fn(async (options: { type: string; repositoryNames?: string[] }) => {
      if (!options.repositoryNames) {
        return {
          token: "ghs_installation",
          expiresAt: "2099-01-01T00:00:00Z",
          permissions: granted,
        };
      }
      n += 1;
      return { token: `ghs_scoped${n}`, expiresAt, permissions: {} };
    });
    vi.mocked(createAppAuth).mockReturnValue(stub<ReturnType<typeof createAppAuth>>(auth));
    return auth;
  }

  function scopedCalls(auth: ReturnType<typeof programAuth>) {
    return auth.mock.calls.filter(([options]) => options.repositoryNames !== undefined);
  }

  it("requests a token for the one repository with the worker permissions the installation has", async () => {
    const auth = programAuth();

    const result = await getRepoScopedToken("https://github.com/org/repo.git");

    assert.equal(result.token, "ghs_scoped1");
    assert.deepEqual(scopedCalls(auth), [
      [
        {
          type: "installation",
          repositoryNames: ["repo"],
          permissions: {
            contents: "write",
            pull_requests: "write",
            checks: "read",
            metadata: "read",
          },
        },
      ],
    ]);
  });

  it("caches per repository", async () => {
    const auth = programAuth();

    await getRepoScopedToken("org/repo");
    await getRepoScopedToken("https://github.com/org/repo.git");
    assert.equal(scopedCalls(auth).length, 1);

    const other = await getRepoScopedToken("org/other");
    assert.equal(other.token, "ghs_scoped2");
    assert.equal(scopedCalls(auth).length, 2);
  });

  it("mints once for concurrent requests for the same repository", async () => {
    const auth = programAuth();

    const [first, second] = await Promise.all([
      getRepoScopedToken("https://github.com/org/repo.git"),
      getRepoScopedToken("https://github.com/org/repo.git"),
    ]);

    assert.equal(scopedCalls(auth).length, 1);
    assert.equal(first.token, "ghs_scoped1");
    assert.equal(second.token, "ghs_scoped1");
  });

  it("refreshes a cached token inside the 5-minute expiry buffer", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
      const auth = programAuth("2030-01-01T01:00:00Z");

      await getRepoScopedToken("org/repo");
      vi.setSystemTime(new Date("2030-01-01T00:50:00Z"));
      await getRepoScopedToken("org/repo");
      assert.equal(scopedCalls(auth).length, 1);

      vi.setSystemTime(new Date("2030-01-01T00:56:00Z"));
      const refreshed = await getRepoScopedToken("org/repo");
      assert.equal(refreshed.token, "ghs_scoped2");
      assert.equal(scopedCalls(auth).length, 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("registers the scoped token for redaction", async () => {
    programAuth();

    await getRepoScopedToken("org/repo");

    assert.ok(vi.mocked(registerSecret).mock.calls.some(([value]) => value === "ghs_scoped1"));
  });

  it("is cleared by clearGitHubTokenCache", async () => {
    const auth = programAuth();

    await getRepoScopedToken("org/repo");
    clearGitHubTokenCache();
    const again = await getRepoScopedToken("org/repo");

    assert.equal(again.token, "ghs_scoped2");
    assert.equal(scopedCalls(auth).length, 2);
  });
});

describe("getAuthenticatedCloneUrl", () => {
  it("embeds the repo-scoped token when scoped", async () => {
    withFiles({
      "/secure/auth/github.json": JSON.stringify({ appId: "1", installationId: "2" }),
      "/secure/auth/github-app.pem": "pem",
    });
    loadGitHubCredentials();
    clearGitHubTokenCache();
    const auth = vi.fn(async (options: { type: string; repositoryNames?: string[] }) => ({
      token: options.repositoryNames ? "ghs_scoped" : "ghs_installation",
      expiresAt: "2099-01-01T00:00:00Z",
      permissions: { contents: "write" },
    }));
    vi.mocked(createAppAuth).mockReturnValue(stub<ReturnType<typeof createAppAuth>>(auth));

    assert.equal(
      await getAuthenticatedCloneUrl("org/repo", { scoped: true }),
      "https://x-access-token:ghs_scoped@github.com/org/repo.git",
    );
    assert.equal(
      await getAuthenticatedCloneUrl("org/repo"),
      "https://x-access-token:ghs_installation@github.com/org/repo.git",
    );
  });
});

describe("parseRepoUrl", () => {
  it("parses owner/repo shorthand", () => {
    const result = parseRepoUrl("myorg/myrepo");
    assert.deepEqual(result, { owner: "myorg", repo: "myrepo" });
  });

  it("parses HTTPS URL", () => {
    const result = parseRepoUrl("https://github.com/myorg/myrepo");
    assert.deepEqual(result, { owner: "myorg", repo: "myrepo" });
  });

  it("parses HTTPS URL with .git suffix", () => {
    const result = parseRepoUrl("https://github.com/myorg/myrepo.git");
    assert.deepEqual(result, { owner: "myorg", repo: "myrepo" });
  });

  it("throws for invalid URLs", () => {
    assert.throws(() => parseRepoUrl("not-a-url"), /Cannot parse repository URL/);
  });

  it("throws for empty string", () => {
    assert.throws(() => parseRepoUrl(""), /Cannot parse repository URL/);
  });
});
