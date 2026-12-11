import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { join, resolve, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConfigurationDir,
  getDataDir,
  getDefaultConfigurationDir,
  getDownloadsDir,
  getRepositoriesDir,
} from "../config.js";
import {
  DATA_DENY_REASON,
  baseReadable,
  bashAllowedDataPaths,
  createCredentialGuard,
  defaultDataAccess,
  migrationDataAccess,
  queryDataAccess,
  testerDataAccess,
  workerDataAccess,
  type DataAccess,
} from "./credentialGuard.js";

vi.mock("node:os", () => ({ tmpdir: () => "/tmp" }));
vi.mock("../config.js", () => ({
  getConfigurationDir: vi.fn(),
  getDataDir: vi.fn(),
  getDefaultConfigurationDir: vi.fn(),
  getDownloadsDir: vi.fn(),
  getRepositoriesDir: vi.fn(),
}));

const CWD = resolve("/srv");
const DATA = join(CWD, "data");
const REPOS = join(DATA, "repositories");
const DEFAULTS = join(DATA, "default_configuration");
const SKILLS = join(DATA, "skill-plugins");
const CONFIGURATION = join(DATA, "configuration");
const DOWNLOADS = join(DATA, "downloads");
const CACHE = join(DATA, "cache", "files");
const WORKTREE = join(DATA, "worktrees", "repo", "worker-1");
const ABS_FILE = resolve("/abs/b.md");
const PRIVATE_U1_S1 = join(DOWNLOADS, "private+U1+S1");

beforeEach(() => {
  vi.mocked(getDataDir).mockReturnValue(DATA);
  vi.mocked(getRepositoriesDir).mockReturnValue(REPOS);
  vi.mocked(getDefaultConfigurationDir).mockReturnValue(DEFAULTS);
  vi.mocked(getConfigurationDir).mockReturnValue(CONFIGURATION);
  vi.mocked(getDownloadsDir).mockReturnValue(DOWNLOADS);
});

describe("baseReadable / defaultDataAccess", () => {
  it("covers the repositories, the shipped instructions and the skill plugins", () => {
    expect(baseReadable()).toEqual([REPOS, DEFAULTS, SKILLS]);
  });

  it("grants no writes and no file-only reads", () => {
    expect(defaultDataAccess()).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS],
      readableFiles: [],
      writable: [],
      confineWrites: false,
    });
  });
});

describe("queryDataAccess", () => {
  it("opens the session's own downloads folder to read and write", () => {
    expect(queryDataAccess({ sessionId: "sess-1" })).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, join(DOWNLOADS, "sess-1")],
      readableFiles: [],
      writable: [join(DOWNLOADS, "sess-1")],
      confineWrites: false,
    });
  });

  it("writes only the private folder of a private-conversation run", () => {
    expect(queryDataAccess({ sessionId: "S1", privateUserId: "U1" })).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, join(DOWNLOADS, "S1")],
      readableFiles: [],
      writable: [PRIVATE_U1_S1],
      confineWrites: false,
    });
  });
});

describe("data access through the credential guard", () => {
  const DENIED = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: DATA_DENY_REASON,
    },
  };
  const ALLOWED = { continue: true };

  function hookFor(access: DataAccess): HookCallback {
    return createCredentialGuard({
      protectedRoots: ["/srv/secure"],
      dataDir: DATA,
      access: () => access,
      deps: { realpath: vi.fn(async (p: string) => p) },
    }).hooks[0];
  }

  async function run(access: DataAccess, toolName: string, toolInput: unknown) {
    return hookFor(access)(
      {
        hook_event_name: "PreToolUse",
        session_id: "s",
        transcript_path: "/t",
        cwd: REPOS,
        tool_name: toolName,
        tool_input: toolInput,
        tool_use_id: "u",
      },
      "u",
      { signal: new AbortController().signal },
    );
  }

  const privateFile = join(PRIVATE_U1_S1, "x.pdf");

  it("denies a query run reading a cached Slack file", async () => {
    expect(
      await run(queryDataAccess({ sessionId: "S1" }), "Read", {
        file_path: join(CACHE, "F1.pdf"),
      }),
    ).toEqual(DENIED);
  });

  it("allows a private run to read its own private folder", async () => {
    expect(
      await run(queryDataAccess({ sessionId: "S1", privateUserId: "U1" }), "Read", {
        file_path: privateFile,
      }),
    ).toEqual(ALLOWED);
  });

  it("denies the shared run of the session reading a private folder", async () => {
    expect(
      await run(queryDataAccess({ sessionId: "S1" }), "Read", { file_path: privateFile }),
    ).toEqual(DENIED);
  });

  it("denies another user's private run reading or searching the private folder", async () => {
    const access = queryDataAccess({ sessionId: "S1", privateUserId: "U2" });
    expect(await run(access, "Read", { file_path: privateFile })).toEqual(DENIED);
    expect(await run(access, "Glob", { pattern: "*", path: PRIVATE_U1_S1 })).toEqual(DENIED);
    expect(await run(access, "Glob", { pattern: "*", path: DOWNLOADS })).toEqual(DENIED);
  });

  it("denies the same user's private run of another session reading the private folder", async () => {
    expect(
      await run(queryDataAccess({ sessionId: "S2", privateUserId: "U1" }), "Read", {
        file_path: privateFile,
      }),
    ).toEqual(DENIED);
  });

  it("lets a private run read the shared folder but write only its private folder", async () => {
    const access = queryDataAccess({ sessionId: "S1", privateUserId: "U1" });
    expect(
      await run(access, "Write", { file_path: join(DOWNLOADS, "S1", "out.txt"), content: "x" }),
    ).toEqual(DENIED);
    expect(
      await run(access, "Write", { file_path: join(PRIVATE_U1_S1, "out.txt"), content: "x" }),
    ).toEqual(ALLOWED);
    expect(await run(access, "Read", { file_path: join(DOWNLOADS, "S1", "a.txt") })).toEqual(
      ALLOWED,
    );
  });

  it("denies a worker run reading a private folder", async () => {
    expect(
      await run(workerDataAccess({ worktreePath: WORKTREE, sessionId: "S1" }), "Read", {
        file_path: privateFile,
      }),
    ).toEqual(DENIED);
  });

  it("denies a tester run reading a private folder", async () => {
    expect(
      await run(testerDataAccess({ worktreePath: WORKTREE, sessionId: "S1" }), "Read", {
        file_path: privateFile,
      }),
    ).toEqual(DENIED);
  });

  it("denies a migration run reading a private folder", async () => {
    expect(
      await run(migrationDataAccess([`${CONFIGURATION}/user/a.md`]), "Read", {
        file_path: privateFile,
      }),
    ).toEqual(DENIED);
  });
});

describe("workerDataAccess", () => {
  it("confines writes to the worktree, the session downloads folder and the temp dir", () => {
    expect(
      workerDataAccess({ worktreePath: WORKTREE, sessionId: "s", extraReadable: ["/x"] }),
    ).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, WORKTREE, join(DOWNLOADS, "s"), "/x"],
      readableFiles: [],
      writable: [WORKTREE, join(DOWNLOADS, "s"), "/tmp"],
      confineWrites: true,
    });
  });

  it("omits the downloads folder without a session", () => {
    expect(workerDataAccess({ worktreePath: WORKTREE })).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, WORKTREE],
      readableFiles: [],
      writable: [WORKTREE, "/tmp"],
      confineWrites: true,
    });
  });
});

describe("testerDataAccess", () => {
  it("adds the recordings folder, resolved absolute, to the worker access", () => {
    const access = testerDataAccess({
      worktreePath: WORKTREE,
      sessionId: "s",
      recordingsDir: [DATA, "tester", "..", "tester", "recordings"].join(sep),
    });
    expect(access.readable).toEqual([
      REPOS,
      DEFAULTS,
      SKILLS,
      WORKTREE,
      join(DOWNLOADS, "s"),
      join(DATA, "tester", "recordings"),
    ]);
    expect(access.writable).toEqual([WORKTREE, join(DOWNLOADS, "s"), "/tmp"]);
    expect(access.confineWrites).toBe(true);
  });

  it("equals the worker access without a recordings folder", () => {
    expect(testerDataAccess({ worktreePath: WORKTREE })).toEqual(
      workerDataAccess({ worktreePath: WORKTREE }),
    );
  });
});

describe("migrationDataAccess", () => {
  it("resolves the files against the cwd and confines writes to them and the overrides", () => {
    vi.spyOn(process, "cwd").mockReturnValue(CWD);
    expect(migrationDataAccess(["data/configuration/user/a.md", ABS_FILE])).toEqual({
      readable: [
        REPOS,
        DEFAULTS,
        SKILLS,
        CONFIGURATION,
        join(CONFIGURATION, "user", "a.md"),
        ABS_FILE,
      ],
      readableFiles: [],
      writable: [CONFIGURATION, join(CONFIGURATION, "user", "a.md"), ABS_FILE],
      confineWrites: true,
    });
  });
});

describe("bashAllowedDataPaths", () => {
  it("is the union of the readable, file-only and writable paths", () => {
    expect(
      bashAllowedDataPaths({
        readable: ["/a", "/b"],
        readableFiles: ["/c"],
        writable: ["/b", "/d"],
        confineWrites: true,
      }),
    ).toEqual(["/a", "/b", "/c", "/d"]);
  });
});
