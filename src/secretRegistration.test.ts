import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync, readdirSync, readFileSync, type Dirent, type PathLike } from "node:fs";
import { registerCredentialSecrets } from "./secretRegistration.js";
import { registerPemOrJsonFile, registerSecret } from "./secretRedaction.js";
import { stub } from "./testStubs.js";
import { logger } from "./logger.js";

vi.mock("node:fs", () => ({ existsSync: vi.fn(), readdirSync: vi.fn(), readFileSync: vi.fn() }));
vi.mock("./secretRedaction.js", () => ({
  registerSecret: vi.fn(),
  registerPemOrJsonFile: vi.fn(),
}));
vi.mock("./secureDir.js", () => ({ getAuthDirSync: () => "/unused" }));
vi.mock("./logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const readdirWithTypes: (path: PathLike, options: { withFileTypes: true }) => Dirent[] =
  readdirSync;

type DirTree = Record<string, Record<string, "file" | "dir">>;

function dirent(name: string, kind: "file" | "dir"): Dirent {
  return stub<Dirent>({
    name,
    isDirectory: () => kind === "dir",
    isFile: () => kind === "file",
  });
}

function withAuthDir(tree: DirTree, files: Record<string, string>): void {
  vi.mocked(existsSync).mockImplementation((p) => String(p) in tree || String(p) in files);
  vi.mocked(readdirWithTypes).mockImplementation((p) =>
    Object.entries(tree[String(p)] ?? {}).map(([name, kind]) => dirent(name, kind)),
  );
  vi.mocked(readFileSync).mockImplementation((p) => {
    const content = files[String(p)];
    if (content === undefined) throw new Error(`ENOENT ${String(p)}`);
    return content;
  });
}

const deps = { getAuthDirSync: () => "/secure/auth" };

describe("registerCredentialSecrets", () => {
  beforeEach(() => {
    vi.mocked(registerSecret).mockReset();
    vi.mocked(registerPemOrJsonFile).mockReset();
    vi.mocked(logger.warn).mockClear();
  });

  it("registers every .env value and every other file under the auth dir", () => {
    withAuthDir(
      {
        "/secure/auth": { ".env": "file", "github.json": "file", nested: "dir" },
        "/secure/auth/nested": { "key.pem": "file" },
      },
      {
        "/secure/auth/.env": "API_KEY=abcdefgh123\nOTHER=zyxwvuts987\n",
        "/secure/auth/github.json": '{"appId":"1"}',
        "/secure/auth/nested/key.pem": "-----BEGIN KEY-----\nAAAA\n-----END KEY-----",
      },
    );

    registerCredentialSecrets(deps);

    expect(vi.mocked(registerSecret).mock.calls).toEqual([["abcdefgh123"], ["zyxwvuts987"]]);
    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([
      ['{"appId":"1"}'],
      ["-----BEGIN KEY-----\nAAAA\n-----END KEY-----"],
    ]);
  });

  it("does nothing when the auth dir is missing", () => {
    withAuthDir({}, {});

    registerCredentialSecrets(deps);

    expect(registerSecret).not.toHaveBeenCalled();
    expect(registerPemOrJsonFile).not.toHaveBeenCalled();
  });

  it("registers the other files when there is no .env", () => {
    withAuthDir({ "/secure/auth": { "slack.json": "file" } }, { "/secure/auth/slack.json": "{}" });

    registerCredentialSecrets(deps);

    expect(registerSecret).not.toHaveBeenCalled();
    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
  });

  it("keeps going when one file cannot be read", () => {
    withAuthDir(
      { "/secure/auth": { "broken.json": "file", "slack.json": "file" } },
      { "/secure/auth/slack.json": "{}" },
    );

    registerCredentialSecrets(deps);

    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
  });

  it("logs and skips an unreadable .env, still registering the other files", () => {
    withAuthDir(
      { "/secure/auth": { ".env": "file", "slack.json": "file" } },
      { "/secure/auth/slack.json": "{}" },
    );
    vi.mocked(existsSync).mockReturnValue(true);

    expect(() => registerCredentialSecrets(deps)).not.toThrow();

    expect(registerSecret).not.toHaveBeenCalled();
    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("/secure/auth/.env"));
  });

  it("logs and skips a directory that cannot be listed, still registering its siblings", () => {
    withAuthDir(
      { "/secure/auth": { locked: "dir", "slack.json": "file" } },
      { "/secure/auth/slack.json": "{}" },
    );
    const listed = vi.mocked(readdirWithTypes).getMockImplementation();
    vi.mocked(readdirWithTypes).mockImplementation((p, options) => {
      if (String(p) === "/secure/auth/locked") throw new Error("EACCES");
      return listed?.(p, options) ?? [];
    });

    expect(() => registerCredentialSecrets(deps)).not.toThrow();

    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("/secure/auth/locked"));
  });

  it("logs instead of throwing when the auth dir cannot be resolved", () => {
    const failing = {
      getAuthDirSync: () => {
        throw new Error("initSecureDir() must run");
      },
    };

    expect(() => registerCredentialSecrets(failing)).not.toThrow();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("initSecureDir() must run"));
  });
});
