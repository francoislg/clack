import { join, resolve } from "node:path";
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

// The mocked getters run only inside tests, after these constants are initialized.
vi.mock(import("./secureDir.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getSecureDirSync: () => SECURE,
}));
vi.mock(import("./config.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getRepositoriesDir: () => REPOSITORIES,
  getClaudeConfigDir: () => CLAUDE,
  getSessionsDir: () => SESSIONS,
  getWorktreeSessionsDir: () => WORKTREE_SESSIONS,
  getStateDir: () => STATE,
  getBackupsDir: () => BACKUPS,
  getDataDir: () => DATA,
}));

const HOME = resolve("/home/u");
const CLAUDE = join(HOME, ".claude");
const OPT_MCP = resolve("/opt/mcp");
const MCP_INDEX = join(OPT_MCP, "index.js");
const PROJECT = resolve("/project");
const SECURE = join(PROJECT, "secure");
const AUTH = join(SECURE, "auth");
const SA_JSON = join(AUTH, "sa.json");
const DATA = join(PROJECT, "data");
const REPOSITORIES = join(DATA, "repositories");
const SESSIONS = join(DATA, "sessions");
const WORKTREE_SESSIONS = join(DATA, "worktree-sessions");
const STATE = join(DATA, "state");
const BACKUPS = join(DATA, "backups");
const DOWNLOADS = join(DATA, "downloads");
const LINK = resolve("/link");

const DIRECTORIES = [
  resolve("/"),
  resolve("/home"),
  HOME,
  CLAUDE,
  resolve("/opt"),
  OPT_MCP,
  PROJECT,
  SECURE,
  AUTH,
  DATA,
  REPOSITORIES,
  SESSIONS,
  DOWNLOADS,
];
const FILES = [SA_JSON, MCP_INDEX];
const SYMLINKS: Record<string, string> = { [LINK]: PROJECT };

const ROOTS: ProtectedRoot[] = [
  { label: "credentials directory", path: SECURE },
  { label: "Claude config directory", path: CLAUDE },
  { label: "repositories directory", path: REPOSITORIES },
  { label: "sessions directory", path: SESSIONS },
  { label: "worktree sessions directory", path: WORKTREE_SESSIONS },
  { label: "state directory", path: STATE },
  { label: "backups directory", path: BACKUPS },
  { label: "plugin data directory", path: join(DATA, "plugins") },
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
    homedir: vi.fn(() => HOME),
    cwd: vi.fn(() => PROJECT),
    env: { SECURE },
  };
});

function check(server: Parameters<typeof checkStdioServer>[0]) {
  return checkStdioServer(server, ROOTS, deps);
}

describe("checkStdioServer", () => {
  it("refuses a filesystem server rooted above the credentials directory", () => {
    const result = check({ command: "npx", args: ["@mcp/server-filesystem", PROJECT] });

    expect(result).toEqual({
      refused: true,
      reason: `arg "${PROJECT}" (${PROJECT}) contains the credentials directory (${SECURE})`,
    });
  });

  it("refuses a filesystem server rooted at data/, which contains the repositories", () => {
    const result = check({ command: "npx", args: ["@mcp/server-filesystem", "data/"] });

    expect(result).toMatchObject({ refused: true });
    expect(result.refused && result.reason).toContain("contains the repositories directory");
  });

  it("refuses an arg inside or equal to a protected root", () => {
    expect(check({ command: "x", args: [AUTH] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining("is inside the credentials directory"),
    });
    expect(check({ command: "x", args: [REPOSITORIES] })).toMatchObject({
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
    expect(check({ command: "x", args: [join(LINK, "secure")] })).toMatchObject({
      refused: true,
      reason: expect.stringContaining(`(${SECURE}) is the credentials directory`),
    });
  });

  it("checks the value of a --flag=value arg", () => {
    expect(check({ command: "x", args: [`--root=${SECURE}`] })).toMatchObject({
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
    expect(check({ command: "x", env: { ROOT: DATA } })).toMatchObject({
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
        env: { GOOGLE_APPLICATION_CREDENTIALS: SA_JSON },
      }),
    ).toEqual({ refused: false });
  });

  it("allows an unrelated server", () => {
    expect(
      check({
        command: "node",
        args: [MCP_INDEX, "--stdio", "--port", "https://example.com/a/b", "stdio"],
        env: { TOKEN: "abc", API_URL: "https://example.com/x", CACHE: resolve("/tmp/cache") },
      }),
    ).toEqual({ refused: false });
    expect(check({ command: "npx", args: ["-y", "@scope/some-mcp"] })).toEqual({ refused: false });
  });
});

describe("checkStdioServer embedded paths", () => {
  it("refuses inline code that reads a file inside the credentials directory", () => {
    const envFile = join(AUTH, ".env");
    const code = `require('fs').readFileSync('${envFile}')`;

    expect(check({ command: "node", args: ["-e", code] })).toEqual({
      refused: true,
      reason: `arg "${code}" names ${envFile}, which is inside the credentials directory (${SECURE})`,
    });
  });

  it("refuses a docker volume that mounts the credentials directory", () => {
    expect(
      check({ command: "docker", args: ["run", "-v", "/project/secure:/s", "image"] }),
    ).toEqual({
      refused: true,
      reason: `arg "/project/secure:/s" names ${SECURE}, which is the credentials directory (${SECURE})`,
    });
  });

  it("refuses a bind mount whose source is the sessions directory", () => {
    expect(
      check({
        command: "docker",
        args: ["run", "--mount", `type=bind,src=${SESSIONS},dst=/x`, "image"],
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
    expect(check({ command: "x", args: [DOWNLOADS] })).toEqual({ refused: false });
  });

  it("refuses an arg naming the sessions directory", () => {
    expect(check({ command: "x", args: [SESSIONS] })).toEqual({
      refused: true,
      reason: `arg "${SESSIONS}" (${SESSIONS}) is the sessions directory (${SESSIONS})`,
    });
  });
});

describe("checkStdioServer Windows paths", () => {
  const WINDOWS_DIRECTORIES = [
    "E:\\",
    "E:\\project",
    "E:\\project\\secure",
    "\\\\host\\share\\",
    "\\\\host\\share\\secure",
    "E:\\project\\secure\\bin",
  ];
  const WINDOWS_ROOTS: ProtectedRoot[] = [
    { label: "credentials directory", path: "E:\\project\\secure" },
  ];
  let windowsDeps: CredentialCheckDeps;

  beforeEach(() => {
    windowsDeps = {
      realpath: vi.fn<CredentialCheckDeps["realpath"]>((path) => {
        if (WINDOWS_DIRECTORIES.includes(path)) return path;
        throw missing(path);
      }),
      isDirectory: vi.fn<CredentialCheckDeps["isDirectory"]>((path) =>
        WINDOWS_DIRECTORIES.includes(path),
      ),
      homedir: vi.fn(() => "E:\\home\\u"),
      cwd: vi.fn(() => "E:\\project"),
      env: {},
    };
  });

  it.runIf(process.platform === "win32")(
    "refuses an arg embedding a UNC path inside a protected root, and allows another share",
    () => {
      const uncRoots: ProtectedRoot[] = [
        { label: "credentials directory", path: "\\\\host\\share\\secure" },
      ];
      expect(
        checkStdioServer(
          { command: "x", args: ["--config=\\\\host\\share\\secure\\a.json"] },
          uncRoots,
          windowsDeps,
        ),
      ).toMatchObject({ refused: true, reason: expect.stringContaining("credentials directory") });
      expect(
        checkStdioServer(
          { command: "x", args: ["--config=\\\\host\\share\\other.json"] },
          uncRoots,
          windowsDeps,
        ),
      ).toEqual({ refused: false });
    },
  );

  function checkWindows(server: Parameters<typeof checkStdioServer>[0]) {
    return checkStdioServer(server, WINDOWS_ROOTS, windowsDeps);
  }

  it.runIf(process.platform === "win32")(
    "refuses a command whose drive path lies inside a protected root",
    () => {
      expect(checkWindows({ command: "E:\\project\\secure\\bin\\srv.exe" })).toMatchObject({
        refused: true,
        reason: expect.stringContaining("is inside the credentials directory"),
      });
    },
  );

  it.runIf(process.platform === "win32")(
    "refuses an env value naming a protected root with backslashes",
    () => {
      expect(checkWindows({ command: "x", env: { ROOT: "E:\\project\\secure" } })).toMatchObject({
        refused: true,
        reason: expect.stringContaining("env ROOT"),
      });
    },
  );

  it.runIf(process.platform === "win32")(
    "refuses args embedding a drive path to a protected root",
    () => {
      expect(checkWindows({ command: "docker", args: ["-vE:\\project\\secure"] })).toMatchObject({
        refused: true,
        reason: expect.stringContaining("which is the credentials directory"),
      });
      expect(
        checkWindows({ command: "docker", args: ["-v", "E:\\project\\secure:/s"] }),
      ).toMatchObject({
        refused: true,
        reason: expect.stringContaining("which is the credentials directory"),
      });
      expect(
        checkWindows({ command: "docker", args: ["--mount", "src=E:\\project\\secure"] }),
      ).toMatchObject({
        refused: true,
        reason: expect.stringContaining("which is the credentials directory"),
      });
    },
  );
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
          headers: { "X-Key-File": SA_JSON },
        },
        ROOTS,
        deps,
      ),
    ).toEqual({
      refused: true,
      reason: `header X-Key-File names ${SA_JSON}, which is inside the credentials directory (${SECURE})`,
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
      checkStdioServerSafely({ command: "x", args: [PROJECT] }, () => ROOTS, deps),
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

    expect(checkStdioServerSafely({ command: "x", args: [OPT_MCP] }, () => ROOTS, deps)).toEqual({
      refused: true,
      reason: `its paths could not be checked: EACCES: permission denied, realpath '${SECURE}'`,
    });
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
