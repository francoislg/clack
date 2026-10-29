import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkRemoteServer,
  checkRemoteServerSafely,
  checkStdioServer,
  checkStdioServerSafely,
  getProtectedRoots,
  reportRefusedMcpServer,
  type CredentialCheckDeps,
  type ProtectedRoot,
} from "./mcpCredentialCheck.js";
import type { OwnerNoticeDeps } from "./slack/ownerDm.js";
import { logger } from "./logger.js";

vi.mock(import("./secureDir.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getSecureDirSync: () => "/project/secure",
}));
vi.mock(import("./config.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getRepositoriesDir: () => "/project/data/repositories",
  getClaudeConfigDir: () => "/home/u/.claude",
  getSessionsDir: () => "/project/data/sessions",
  getWorktreeSessionsDir: () => "/project/data/worktree-sessions",
  getStateDir: () => "/project/data/state",
  getBackupsDir: () => "/project/data/backups",
  getDataDir: () => "/project/data",
}));

const DIRECTORIES = [
  "/",
  "/home",
  "/home/u",
  "/home/u/.claude",
  "/opt",
  "/opt/mcp",
  "/project",
  "/project/secure",
  "/project/secure/auth",
  "/project/data",
  "/project/data/repositories",
  "/project/data/sessions",
  "/project/data/downloads",
];
const FILES = ["/project/secure/auth/sa.json", "/opt/mcp/index.js"];
const SYMLINKS: Record<string, string> = { "/link": "/project" };

const ROOTS: ProtectedRoot[] = [
  { label: "credentials directory", path: "/project/secure" },
  { label: "Claude config directory", path: "/home/u/.claude" },
  { label: "repositories directory", path: "/project/data/repositories" },
  { label: "sessions directory", path: "/project/data/sessions" },
  { label: "worktree sessions directory", path: "/project/data/worktree-sessions" },
  { label: "state directory", path: "/project/data/state" },
  { label: "backups directory", path: "/project/data/backups" },
  { label: "plugin data directory", path: "/project/data/plugins" },
];

function missing(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
}

let deps: CredentialCheckDeps;

beforeEach(() => {
  deps = {
    realpath: vi.fn<CredentialCheckDeps["realpath"]>((path) => {
      const link = SYMLINKS[path];
      if (link) return link;
      if (DIRECTORIES.includes(path) || FILES.includes(path)) return path;
      throw missing(path);
    }),
    isDirectory: vi.fn<CredentialCheckDeps["isDirectory"]>((path) => DIRECTORIES.includes(path)),
    homedir: vi.fn(() => "/home/u"),
    cwd: vi.fn(() => "/project"),
    env: { SECURE: "/project/secure" },
  };
});

function check(server: Parameters<typeof checkStdioServer>[0]) {
  return checkStdioServer(server, ROOTS, deps);
}

describe("checkStdioServer", () => {
  it("refuses a filesystem server rooted above the credentials directory", () => {
    const result = check({ command: "npx", args: ["@mcp/server-filesystem", "/project"] });

    expect(result).toEqual({
      refused: true,
      reason: 'arg "/project" (/project) contains the credentials directory (/project/secure)',
    });
  });

  it("refuses a filesystem server rooted at data/, which contains the repositories", () => {
    const result = check({ command: "npx", args: ["@mcp/server-filesystem", "data/"] });

    expect(result).toMatchObject({ refused: true });
    expect(result.refused && result.reason).toContain("contains the repositories directory");
  });

  it("refuses an arg inside or equal to a protected root", () => {
    expect(check({ command: "x", args: ["/project/secure/auth"] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("is inside the credentials directory"),
    });
    expect(check({ command: "x", args: ["/project/data/repositories"] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("is the repositories directory"),
    });
  });

  it("resolves relative args against the cwd", () => {
    expect(check({ command: "x", args: ["."] })).toMatchObject({ refused: true });
    expect(check({ command: "x", args: ["./secure"] })).toMatchObject({ refused: true });
    expect(check({ command: "x", args: ["secure/auth/new-file"] })).toMatchObject({
      refused: true,
    });
  });

  it("expands ~ to the home directory", () => {
    expect(check({ command: "x", args: ["~/.claude"] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("is the Claude config directory"),
    });
    expect(check({ command: "x", args: ["~"] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("contains the Claude config directory"),
    });
  });

  it("expands environment variables and follows symlinks", () => {
    expect(check({ command: "x", args: ["${SECURE}/auth"] })).toMatchObject({ refused: true });
    expect(check({ command: "x", args: ["$SECURE"] })).toMatchObject({ refused: true });
    expect(check({ command: "x", args: ["/link/secure"] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("(/project/secure) is the credentials directory"),
    });
  });

  it("checks the value of a --flag=value arg", () => {
    expect(check({ command: "x", args: ["--root=/project/secure"] })).toMatchObject({
      refused: true,
    });
  });

  it("refuses a command path inside a protected root", () => {
    expect(check({ command: "./secure/bin/mcp" })).toMatchObject({
      refused: true,
      reason: expect.stringContaining('command "./secure/bin/mcp"'),
    });
  });

  it("refuses an env value that resolves to a protected directory or one containing it", () => {
    expect(check({ command: "x", env: { ROOT: "/project/data" } })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("env ROOT"),
    });
    expect(check({ command: "x", env: { ROOT: "~/.claude" } })).toMatchObject({ refused: true });
    expect(check({ command: "x", env: { ROOT: "./secure/auth" } })).toMatchObject({
      refused: true,
    });
  });

  it("allows an env value that is a regular file inside the credentials directory", () => {
    expect(
      check({
        command: "x",
        env: { GOOGLE_APPLICATION_CREDENTIALS: "/project/secure/auth/sa.json" },
      }),
    ).toEqual({ refused: false });
  });

  it("allows an unrelated server", () => {
    expect(
      check({
        command: "node",
        args: ["/opt/mcp/index.js", "--stdio", "--port", "https://example.com/a/b", "stdio"],
        env: { TOKEN: "abc", API_URL: "https://example.com/x", CACHE: "/tmp/cache" },
      }),
    ).toEqual({ refused: false });
    expect(check({ command: "npx", args: ["-y", "@scope/some-mcp"] })).toEqual({ refused: false });
  });
});

describe("checkStdioServer embedded paths", () => {
  it("refuses inline code that reads a file inside the credentials directory", () => {
    expect(
      check({
        command: "node",
        args: ["-e", "require('fs').readFileSync('/project/secure/auth/.env')"],
      }),
    ).toEqual({
      refused: true,
      reason:
        "arg \"require('fs').readFileSync('/project/secure/auth/.env')\" names /project/secure/auth/.env, which is inside the credentials directory (/project/secure)",
    });
  });

  it("refuses a docker volume that mounts the credentials directory", () => {
    expect(
      check({ command: "docker", args: ["run", "-v", "/project/secure:/s", "image"] }),
    ).toEqual({
      refused: true,
      reason:
        'arg "/project/secure:/s" names /project/secure, which is the credentials directory (/project/secure)',
    });
  });

  it("refuses a bind mount whose source is the sessions directory", () => {
    expect(
      check({
        command: "docker",
        args: ["run", "--mount", "type=bind,src=/project/data/sessions,dst=/x", "image"],
      }),
    ).toMatchObject({
      refused: true,
      reason: expect.stringContaining("which is the sessions directory"),
    });
  });

  it("allows a relative fragment under a cwd that contains a protected root", () => {
    expect(check({ command: "node", args: ["--eval=console.log(./x)"] })).toEqual({
      refused: false,
    });
  });

  it("allows an arg naming the downloads directory", () => {
    expect(check({ command: "x", args: ["/project/data/downloads"] })).toEqual({ refused: false });
  });

  it("refuses an arg naming the sessions directory", () => {
    expect(check({ command: "x", args: ["/project/data/sessions"] })).toEqual({
      refused: true,
      reason:
        'arg "/project/data/sessions" (/project/data/sessions) is the sessions directory (/project/data/sessions)',
    });
  });
});

describe("checkRemoteServer", () => {
  it("allows a header value that holds no path", () => {
    expect(
      checkRemoteServer(
        { url: "https://example.com/mcp", headers: { Authorization: "Bearer abc/def==" } },
        ROOTS,
        deps,
      ),
    ).toEqual({ refused: false });
  });

  it("refuses a header value naming a file inside the credentials directory", () => {
    expect(
      checkRemoteServer(
        {
          url: "https://example.com/mcp",
          headers: { "X-Key-File": "/project/secure/auth/sa.json" },
        },
        ROOTS,
        deps,
      ),
    ).toEqual({
      refused: true,
      reason:
        "header X-Key-File names /project/secure/auth/sa.json, which is inside the credentials directory (/project/secure)",
    });
  });

  it("refuses the server, with the error as the reason, when listing the roots throws", () => {
    expect(
      checkRemoteServerSafely(
        { url: "https://example.com/mcp" },
        () => {
          throw new Error("no credentials dir");
        },
        deps,
      ),
    ).toEqual({ refused: true, reason: "its paths could not be checked: no credentials dir" });
  });
});

describe("getProtectedRoots", () => {
  it("lists the credentials, Claude config, repositories and runtime data directories", () => {
    expect(getProtectedRoots()).toEqual(ROOTS);
  });
});

describe("checkStdioServerSafely", () => {
  it("returns the check's verdict when nothing throws", () => {
    expect(
      checkStdioServerSafely({ command: "x", args: ["/project"] }, () => ROOTS, deps),
    ).toMatchObject({
      refused: true,
      reason: expect.stringContaining("contains the credentials directory"),
    });
    expect(checkStdioServerSafely({ command: "x" }, () => ROOTS, deps)).toEqual({ refused: false });
  });

  it("refuses the server, with the error as the reason, when resolving a path throws", () => {
    vi.mocked(deps.realpath).mockImplementation((path) => {
      throw Object.assign(new Error(`EACCES: permission denied, realpath '${path}'`), {
        code: "EACCES",
      });
    });

    expect(checkStdioServerSafely({ command: "x", args: ["/opt/mcp"] }, () => ROOTS, deps)).toEqual(
      {
        refused: true,
        reason:
          "its paths could not be checked: EACCES: permission denied, realpath '/project/secure'",
      },
    );
  });

  it("refuses the server when listing the protected roots throws", () => {
    const result = checkStdioServerSafely(
      { command: "x" },
      () => {
        throw new Error("no credentials dir");
      },
      deps,
    );

    expect(result).toEqual({
      refused: true,
      reason: "its paths could not be checked: no credentials dir",
    });
  });
});

describe("reportRefusedMcpServer", () => {
  let notice: {
    queueOwnerNotice: ReturnType<typeof vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>>;
    flushOwnerNotices: ReturnType<typeof vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>>;
  };

  beforeEach(() => {
    notice = {
      queueOwnerNotice: vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>(),
      flushOwnerNotices: vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>(async () => undefined),
    };
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
  });

  it("logs an error, queues an owner notice keyed by the server, and flushes the queue", () => {
    reportRefusedMcpServer("fs", "arg contains the credentials directory", notice);

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("'fs'"));
    expect(notice.queueOwnerNotice).toHaveBeenCalledWith(
      {
        titleKey: "mcp.refused.dm_title",
        entryKey: "mcp.refused.dm_entry",
        footerKey: "mcp.refused.dm_footer",
      },
      { server: "fs", reason: "arg contains the credentials directory" },
      "fs",
    );
    expect(notice.flushOwnerNotices).toHaveBeenCalledOnce();
  });
});
