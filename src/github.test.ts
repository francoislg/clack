import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createAppAuth } from "@octokit/auth-app";
import {
  clearGitHubTokenCache,
  getInstallationToken,
  gitHubCredentialsExist,
  loadGitHubCredentials,
  parseRepoUrl,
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
