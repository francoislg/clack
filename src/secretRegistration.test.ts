import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { join } from "node:path";
import { existsSync, readdirSync, readFileSync, type Dirent, type PathLike } from "node:fs";
import { registerCredentialSecrets, type CredentialSecretsDeps } from "./secretRegistration.js";
import { registerPemOrJsonFile, registerSecret } from "./secretRedaction.js";
import { stub } from "./testStubs.js";
import { logger } from "./logger.js";

vi.mock("node:fs", () => ({ existsSync: vi.fn(), readdirSync: vi.fn(), readFileSync: vi.fn() }));
vi.mock("./secretRedaction.js", () => ({
  registerSecret: vi.fn(),
  registerPemOrJsonFile: vi.fn(),
}));
vi.mock("./secureDir.js", () => ({
  getAuthDirSync: () => "/unused",
  getSecureDirSync: () => "/unused",
}));
vi.mock("./logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A POSIX-style fixture path in the platform's form, as `node:path` `join` builds it. */
function p(posixPath: string): string {
  return join(posixPath);
}

const readdirWithTypes: (path: PathLike, options: { withFileTypes: true }) => Dirent[] =
  readdirSync;

type DirTree = Record<string, Record<string, "file" | "dir" | "link">>;

function dirent(name: string, kind: "file" | "dir" | "link"): Dirent {
  return stub<Dirent>({
    name,
    isDirectory: () => kind === "dir",
    isFile: () => kind === "file",
    isSymbolicLink: () => kind === "link",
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

describe("registerCredentialSecrets", () => {
  let deps: CredentialSecretsDeps;
  let realpath: Mock<CredentialSecretsDeps["realpathSync"]>;

  beforeEach(() => {
    vi.mocked(registerSecret).mockReset();
    vi.mocked(registerPemOrJsonFile).mockReset();
    vi.mocked(logger.warn).mockClear();
    vi.mocked(readdirWithTypes).mockClear();
    realpath = vi.fn<CredentialSecretsDeps["realpathSync"]>((path) => path);
    deps = {
      getAuthDirSync: () => p("/secure/auth"),
      getSecureDirSync: () => p("/secure"),
      realpathSync: realpath,
    };
  });

  it("registers every .env value and every other file under the auth dir", () => {
    withAuthDir(
      {
        [p("/secure/auth")]: { ".env": "file", "github.json": "file", nested: "dir" },
        [p("/secure/auth/nested")]: { "key.pem": "file" },
      },
      {
        [p("/secure/auth/.env")]: "API_KEY=abcdefgh123\nOTHER=zyxwvuts987\n",
        [p("/secure/auth/github.json")]: '{"appId":"1"}',
        [p("/secure/auth/nested/key.pem")]: "-----BEGIN KEY-----\nAAAA\n-----END KEY-----",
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
    withAuthDir(
      { [p("/secure/auth")]: { "slack.json": "file" } },
      { [p("/secure/auth/slack.json")]: "{}" },
    );

    registerCredentialSecrets(deps);

    expect(registerSecret).not.toHaveBeenCalled();
    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
  });

  it("keeps going when one file cannot be read", () => {
    withAuthDir(
      { [p("/secure/auth")]: { "broken.json": "file", "slack.json": "file" } },
      { [p("/secure/auth/slack.json")]: "{}" },
    );

    registerCredentialSecrets(deps);

    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
  });

  it("logs and skips an unreadable .env, still registering the other files", () => {
    withAuthDir(
      { [p("/secure/auth")]: { ".env": "file", "slack.json": "file" } },
      { [p("/secure/auth/slack.json")]: "{}" },
    );
    vi.mocked(existsSync).mockReturnValue(true);

    expect(() => registerCredentialSecrets(deps)).not.toThrow();

    expect(registerSecret).not.toHaveBeenCalled();
    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(p("/secure/auth/.env")));
  });

  it("logs and skips a directory that cannot be listed, still registering its siblings", () => {
    withAuthDir(
      { [p("/secure/auth")]: { locked: "dir", "slack.json": "file" } },
      { [p("/secure/auth/slack.json")]: "{}" },
    );
    const listed = vi.mocked(readdirWithTypes).getMockImplementation();
    vi.mocked(readdirWithTypes).mockImplementation((dir, options) => {
      if (String(dir) === p("/secure/auth/locked")) throw new Error("EACCES");
      return listed?.(dir, options) ?? [];
    });

    expect(() => registerCredentialSecrets(deps)).not.toThrow();

    expect(vi.mocked(registerPemOrJsonFile).mock.calls).toEqual([["{}"]]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(p("/secure/auth/locked")));
  });

  it("logs instead of throwing when the auth dir cannot be resolved", () => {
    withAuthDir({}, {});
    const failing = {
      ...deps,
      getAuthDirSync: () => {
        throw new Error("initSecureDir() must run");
      },
    };

    expect(() => registerCredentialSecrets(failing)).not.toThrow();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("initSecureDir() must run"));
  });

  it("registers every value of each plugin's .env", () => {
    withAuthDir(
      {
        [p("/secure/plugins")]: { giphy: "dir", tenor: "dir", "README.md": "file" },
        [p("/secure/plugins/giphy")]: { ".env": "file" },
        [p("/secure/plugins/tenor")]: { ".env": "file" },
      },
      {
        [p("/secure/plugins/giphy/.env")]: "GIPHY_KEY=giphysecret1\n",
        [p("/secure/plugins/tenor/.env")]: "TENOR_KEY=tenorsecret2\nTENOR_ID=tenorclient3\n",
      },
    );

    registerCredentialSecrets(deps);

    expect(vi.mocked(registerSecret).mock.calls).toEqual([
      ["giphysecret1"],
      ["tenorsecret2"],
      ["tenorclient3"],
    ]);
  });

  it("registers nothing and does not throw when the plugins folder is missing", () => {
    withAuthDir({}, {});

    expect(() => registerCredentialSecrets(deps)).not.toThrow();

    expect(registerSecret).not.toHaveBeenCalled();
    expect(readdirWithTypes).not.toHaveBeenCalledWith(p("/secure/plugins"), expect.anything());
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("skips a symlinked plugin folder that resolves outside the plugins folder", () => {
    withAuthDir(
      {
        [p("/secure/plugins")]: { giphy: "dir", escape: "link" },
        [p("/secure/plugins/giphy")]: { ".env": "file" },
        [p("/elsewhere")]: { ".env": "file" },
      },
      {
        [p("/secure/plugins/giphy/.env")]: "GIPHY_KEY=giphysecret1\n",
        [p("/elsewhere/.env")]: "LEAKED=outsidesecret9\n",
      },
    );
    realpath.mockImplementation((path) =>
      path === p("/secure/plugins/escape") ? p("/elsewhere") : path,
    );

    registerCredentialSecrets(deps);

    expect(vi.mocked(registerSecret).mock.calls).toEqual([["giphysecret1"]]);
    expect(realpath).toHaveBeenCalledWith(p("/secure/plugins/escape"));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(p("/secure/plugins/escape resolves outside")),
    );
  });
});
