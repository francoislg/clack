import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { resolve, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { pdfPageCountOf } from "../managedFiles/pdfPageCounts.js";
import type { ContainmentDeps } from "../pathContainment.js";
import {
  CREDENTIAL_DENY_REASON,
  DATA_DENY_REASON,
  GUARDED_FILE_TOOLS,
  createCredentialGuard,
  type DataAccess,
} from "./credentialGuard.js";

vi.mock("../managedFiles/pdfPageCounts.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../managedFiles/pdfPageCounts.js")>()),
  pdfPageCountOf: vi.fn(),
}));

const SECURE = "/srv/secure";
const CLAUDE_DIR = "/home/clack/.claude";
const DATA = "/srv/data";
const REPOS = `${DATA}/repositories`;
const DEFAULTS = `${DATA}/default_configuration`;
const CONFIGURATION = `${DATA}/configuration`;
const OWN_DOWNLOADS = `${DATA}/downloads/sess-1`;
const OTHER_DOWNLOADS = `${DATA}/downloads/sess-2`;
const CACHE = `${DATA}/cache/files`;
const WORKTREE = `${DATA}/worktrees/repo/worker-1`;
const CWD = REPOS;
const SDK_SESSION = "0b1c2d3e-0000-4000-8000-000000000001";
const OTHER_SESSION = "0b1c2d3e-0000-4000-8000-000000000002";
const PROJECT_DIR = `${CLAUDE_DIR}/projects/-srv-data-repositories`;
const OWN_TRANSCRIPT = `${PROJECT_DIR}/${SDK_SESSION}.jsonl`;
const OWN_RESULTS = `${PROJECT_DIR}/${SDK_SESSION}/tool-results`;
const OTHER_RESULTS = `${PROJECT_DIR}/${OTHER_SESSION}/tool-results`;

function enoent(): Error {
  return Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

let realpath: ReturnType<typeof vi.fn<ContainmentDeps["realpath"]>>;
let hook: HookCallback;
let matcher: string | undefined;
let access: DataAccess;

function inputFor(toolName: string, toolInput: unknown, cwd = CWD): PreToolUseHookInput {
  return {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: "/t",
    cwd,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "u",
  };
}

async function run(toolName: string, toolInput: unknown, cwd?: string) {
  return hook(inputFor(toolName, toolInput, cwd), "u", { signal: new AbortController().signal });
}

const DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: CREDENTIAL_DENY_REASON,
  },
};
const DATA_DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: DATA_DENY_REASON,
  },
};
const ALLOWED = { continue: true };

beforeEach(() => {
  const symlinks = new Map([
    [resolve(`${REPOS}/my-repo/link`), resolve(`${SECURE}/auth`)],
    [resolve(`${OWN_RESULTS}/escape.txt`), resolve(`${CLAUDE_DIR}/.credentials.json`)],
    [resolve(`${WORKTREE}/link-state`), resolve(`${DATA}/state`)],
  ]);
  const missing = new Set([resolve(`${SECURE}/auth/newfile`)]);
  realpath = vi.fn<ContainmentDeps["realpath"]>(async (p) => {
    if (missing.has(p)) throw enoent();
    for (const [link, target] of symlinks) {
      if (p === link || p.startsWith(`${link}${sep}`)) return target + p.slice(link.length);
    }
    return p;
  });
  access = { readable: [REPOS, DEFAULTS], readableFiles: [], writable: [], confineWrites: false };
  const guard = createCredentialGuard({
    protectedRoots: [SECURE, CLAUDE_DIR],
    dataDir: DATA,
    access: () => access,
    deps: { realpath },
  });
  hook = guard.hooks[0];
  matcher = guard.matcher;
});

describe("createCredentialGuard", () => {
  it("matches every guarded file tool", () => {
    expect(matcher?.split("|")).toEqual([...GUARDED_FILE_TOOLS]);
  });

  it("allows reading a repository file", async () => {
    expect(await run("Read", { file_path: "my-repo/src/index.ts" })).toEqual(ALLOWED);
  });

  it("denies reading a credential by absolute path", async () => {
    expect(await run("Read", { file_path: `${SECURE}/auth/.env` })).toEqual(DENIED);
  });

  it("denies reading a credential by relative path", async () => {
    expect(await run("Read", { file_path: "../../secure/auth/.env" })).toEqual(DENIED);
  });

  it("denies writing a not-yet-existing file in the credentials directory", async () => {
    expect(await run("Write", { file_path: `${SECURE}/auth/newfile`, content: "x" })).toEqual(
      DENIED,
    );
    expect(realpath).toHaveBeenCalledWith(resolve(`${SECURE}/auth/newfile`));
    expect(realpath).toHaveBeenCalledWith(resolve(`${SECURE}/auth`));
  });

  it("denies editing a credential", async () => {
    expect(
      await run("Edit", {
        file_path: `${SECURE}/auth/slack.json`,
        old_string: "a",
        new_string: "b",
      }),
    ).toEqual(DENIED);
  });

  it("denies reading inside the Claude config directory", async () => {
    expect(await run("Read", { file_path: `${CLAUDE_DIR}/.credentials.json` })).toEqual(DENIED);
  });

  it("denies a notebook path inside the credentials directory", async () => {
    expect(await run("NotebookEdit", { notebook_path: `${SECURE}/x.ipynb` })).toEqual(DENIED);
  });

  it("denies reading through a symlink into the credentials directory", async () => {
    expect(await run("Read", { file_path: "my-repo/link/.env" })).toEqual(DENIED);
  });

  it("allows a sibling directory with a similar name", async () => {
    expect(await run("Read", { file_path: "/srv/secure-backup/file.txt" })).toEqual(ALLOWED);
  });

  it("denies reading a repository .git/config", async () => {
    expect(await run("Read", { file_path: "my-repo/.git/config" })).toEqual(DENIED);
  });

  it("denies reading /proc/self/environ", async () => {
    expect(await run("Read", { file_path: "/proc/self/environ" })).toEqual(DENIED);
  });

  it("denies reading /dev/fd/3", async () => {
    expect(await run("Read", { file_path: "/dev/fd/3" })).toEqual(DENIED);
  });

  it("denies Grep inside a git directory", async () => {
    expect(await run("Grep", { pattern: "token", path: "my-repo/.git" })).toEqual(DENIED);
  });

  it("denies Grep whose glob targets .git", async () => {
    expect(await run("Grep", { pattern: "token", glob: "**/.git/config" })).toEqual(DENIED);
  });

  it("denies Glob whose pattern targets .git/config", async () => {
    expect(await run("Glob", { pattern: "*/.git/config" })).toEqual(DENIED);
  });

  it("denies a .git/config whose segments differ in case", async () => {
    expect(await run("Read", { file_path: "my-repo/.GIT/CONFIG" })).toEqual(DENIED);
    expect(await run("Glob", { pattern: "my-repo/.Git/**" })).toEqual(DENIED);
  });

  it("denies Glob with an absolute pattern under a protected root", async () => {
    expect(await run("Glob", { pattern: `${CLAUDE_DIR}/*` })).toEqual(DENIED);
  });

  it("denies Grep from the filesystem root", async () => {
    expect(await run("Grep", { pattern: "token", path: "/" })).toEqual(DENIED);
  });

  it("denies Grep from the parent of the credentials directory", async () => {
    expect(await run("Grep", { pattern: "token", path: "/srv" })).toEqual(DENIED);
  });

  it("denies Glob with an absolute pattern into the credentials directory", async () => {
    expect(await run("Glob", { pattern: `${SECURE}/**/*` })).toEqual(DENIED);
  });

  it("denies Glob with a relative pattern climbing into the credentials directory", async () => {
    expect(await run("Glob", { pattern: "../../secure/**" })).toEqual(DENIED);
  });

  it("allows a relative Glob without a parent segment", async () => {
    expect(await run("Glob", { pattern: "src/**/*.ts" })).toEqual(ALLOWED);
  });

  it("allows a relative Glob climbing into a sibling repository", async () => {
    expect(await run("Glob", { pattern: "../other-repo/**" }, `${REPOS}/my-repo`)).toEqual(ALLOWED);
  });

  it("allows Grep from a repository root, defaulting to cwd", async () => {
    expect(await run("Grep", { pattern: "token", path: "my-repo" })).toEqual(ALLOWED);
    expect(await run("Grep", { pattern: "token" })).toEqual(ALLOWED);
  });

  it("allows a Glob inside a repository", async () => {
    expect(await run("Glob", { pattern: "src/**/*.ts", path: "my-repo" })).toEqual(ALLOWED);
  });

  it("denies WebFetch of a file: URL", async () => {
    expect(await run("WebFetch", { url: `file://${SECURE}/auth/.env`, prompt: "p" })).toEqual(
      DENIED,
    );
  });

  it("allows WebFetch of an http URL", async () => {
    expect(await run("WebFetch", { url: "https://example.com", prompt: "p" })).toEqual(ALLOWED);
  });

  it("allows input it cannot parse", async () => {
    expect(await run("Read", { nope: 1 })).toEqual(ALLOWED);
    expect(await run("Read", null)).toEqual(ALLOWED);
  });

  it("denies when path resolution fails unexpectedly", async () => {
    realpath.mockRejectedValue(Object.assign(new Error("EACCES"), { code: "EACCES" }));
    expect(await run("Read", { file_path: "my-repo/src/index.ts" })).toEqual(DENIED);
  });

  it("logs the tool and the error when the access callback throws, and denies", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const throwing = createCredentialGuard({
      protectedRoots: [SECURE, CLAUDE_DIR],
      dataDir: DATA,
      access: () => {
        throw new Error("access table unavailable");
      },
      deps: { realpath },
    }).hooks[0];
    const input = inputFor("Read", { file_path: `${DATA}/state/roles.json` });
    expect(await throwing(input, "u", { signal: new AbortController().signal })).toEqual(DENIED);
    expect(warn).toHaveBeenCalledWith(
      "Credential guard denied Read: the target could not be checked: access table unavailable",
    );
  });

  it("never echoes the path in the reason", async () => {
    const result = await run("Read", { file_path: `${SECURE}/auth/.env` });
    expect(JSON.stringify(result)).not.toContain(SECURE);
  });
});

describe("createCredentialGuard: the run's own spilled tool results", () => {
  async function runAs(
    toolName: string,
    toolInput: unknown,
    session = { session_id: SDK_SESSION, transcript_path: OWN_TRANSCRIPT },
  ) {
    return hook({ ...inputFor(toolName, toolInput), ...session }, "u", {
      signal: new AbortController().signal,
    });
  }

  it("allows Read of the run's own tool result", async () => {
    expect(await runAs("Read", { file_path: `${OWN_RESULTS}/mcp-clack-load_skill-1.txt` })).toEqual(
      ALLOWED,
    );
  });

  it("allows Grep and Glob inside the run's own tool-results folder", async () => {
    expect(await runAs("Grep", { pattern: "login", path: OWN_RESULTS })).toEqual(ALLOWED);
    expect(await runAs("Glob", { pattern: `${OWN_RESULTS}/*.txt` })).toEqual(ALLOWED);
  });

  it("denies another session's tool results", async () => {
    expect(
      await runAs("Read", { file_path: `${OTHER_RESULTS}/mcp-clack-load_skill-1.txt` }),
    ).toEqual(DENIED);
    expect(await runAs("Grep", { pattern: "login", path: OTHER_RESULTS })).toEqual(DENIED);
  });

  it("denies the rest of the Claude config directory", async () => {
    expect(await runAs("Read", { file_path: `${CLAUDE_DIR}/.credentials.json` })).toEqual(DENIED);
    expect(await runAs("Read", { file_path: OWN_TRANSCRIPT })).toEqual(DENIED);
    expect(await runAs("Grep", { pattern: "x", path: `${PROJECT_DIR}/${SDK_SESSION}` })).toEqual(
      DENIED,
    );
  });

  it("denies climbing out of the tool-results folder", async () => {
    expect(
      await runAs("Read", { file_path: `${OWN_RESULTS}/../../${OTHER_SESSION}.jsonl` }),
    ).toEqual(DENIED);
  });

  it("denies a symlink in the tool-results folder that points at a credential", async () => {
    expect(await runAs("Read", { file_path: `${OWN_RESULTS}/escape.txt` })).toEqual(DENIED);
  });

  it("denies writing into the run's own tool-results folder", async () => {
    expect(await runAs("Write", { file_path: `${OWN_RESULTS}/x.txt`, content: "x" })).toEqual(
      DENIED,
    );
    expect(
      await runAs("Edit", { file_path: `${OWN_RESULTS}/x.txt`, old_string: "a", new_string: "b" }),
    ).toEqual(DENIED);
  });

  it("opens nothing when the transcript doesn't belong to the session", async () => {
    const mismatched = {
      session_id: SDK_SESSION,
      transcript_path: `${PROJECT_DIR}/${OTHER_SESSION}.jsonl`,
    };
    expect(await runAs("Read", { file_path: `${OWN_RESULTS}/a.txt` }, mismatched)).toEqual(DENIED);
  });

  it("opens nothing for a session id with path characters", async () => {
    const traversal = { session_id: "..", transcript_path: `${PROJECT_DIR}/...jsonl` };
    expect(
      await runAs("Read", { file_path: `${PROJECT_DIR}/tool-results/a.txt` }, traversal),
    ).toEqual(DENIED);
  });
});

describe("createCredentialGuard: Clack's data directory", () => {
  const queryAccess = (): DataAccess => ({
    readable: [REPOS, DEFAULTS, OWN_DOWNLOADS],
    readableFiles: [CACHE],
    writable: [OWN_DOWNLOADS],
    confineWrites: false,
  });
  const workerAccess = (): DataAccess => ({
    readable: [REPOS, DEFAULTS, WORKTREE, OWN_DOWNLOADS],
    readableFiles: [],
    writable: [WORKTREE, OWN_DOWNLOADS, "/tmp"],
    confineWrites: true,
  });
  const migrationAccess = (): DataAccess => ({
    readable: [REPOS, DEFAULTS, CONFIGURATION],
    readableFiles: [],
    writable: [CONFIGURATION, `${DATA}/config.json`],
    confineWrites: true,
  });

  it("denies a query run reading another session's context from its repositories cwd", async () => {
    access = queryAccess();
    expect(await run("Read", { file_path: "../sessions/abc/context.json" })).toEqual(DATA_DENIED);
  });

  it("denies Grep over data/state", async () => {
    access = queryAccess();
    expect(await run("Grep", { pattern: "x", path: `${DATA}/state` })).toEqual(DATA_DENIED);
  });

  it("allows reading the session's own downloads and denies another session's", async () => {
    access = queryAccess();
    expect(await run("Read", { file_path: `${OWN_DOWNLOADS}/report.csv` })).toEqual(ALLOWED);
    expect(await run("Read", { file_path: `${OTHER_DOWNLOADS}/report.csv` })).toEqual(DATA_DENIED);
  });

  it("denies a Glob whose root contains the data directory", async () => {
    access = queryAccess();
    expect(await run("Glob", { pattern: `${DATA}/**/*.json` })).toEqual(DATA_DENIED);
    expect(await run("Grep", { pattern: "x", path: DATA })).toEqual(DATA_DENIED);
    const nested = createCredentialGuard({
      protectedRoots: [SECURE, CLAUDE_DIR],
      dataDir: "/opt/clack/data",
      access: queryAccess,
      deps: { realpath },
    }).hooks[0];
    const input = inputFor("Glob", { pattern: "**/*.json", path: "/opt/clack" }, "/opt/clack");
    expect(await nested(input, "u", { signal: new AbortController().signal })).toEqual(DATA_DENIED);
  });

  it("allows reading a cached Slack file by path but not searching the cache", async () => {
    access = queryAccess();
    expect(await run("Read", { file_path: `${CACHE}/F123.png` })).toEqual(ALLOWED);
    expect(await run("Grep", { pattern: "x", path: CACHE })).toEqual(DATA_DENIED);
    expect(await run("Glob", { pattern: `${CACHE}/*` })).toEqual(DATA_DENIED);
  });

  it("lets a query run write its own downloads, anything outside data, and nothing else in data", async () => {
    access = queryAccess();
    expect(await run("Write", { file_path: `${OWN_DOWNLOADS}/a.txt`, content: "x" })).toEqual(
      ALLOWED,
    );
    expect(await run("Write", { file_path: "/elsewhere/a.txt", content: "x" })).toEqual(ALLOWED);
    expect(await run("Write", { file_path: `${REPOS}/r/a.txt`, content: "x" })).toEqual(
      DATA_DENIED,
    );
  });

  it("lets a migration run edit an allowed file and denies a file outside", async () => {
    access = migrationAccess();
    const edit = { old_string: "a", new_string: "b" };
    expect(await run("Edit", { file_path: `${CONFIGURATION}/user/x.md`, ...edit })).toEqual(
      ALLOWED,
    );
    expect(await run("Edit", { file_path: `${DATA}/state/roles.json`, ...edit })).toEqual(
      DATA_DENIED,
    );
    expect(await run("Edit", { file_path: "/elsewhere/x.md", ...edit })).toEqual(DATA_DENIED);
  });

  it("lets a worker edit a file in its worktree", async () => {
    access = workerAccess();
    const edit = { file_path: "src/app.ts", old_string: "a", new_string: "b" };
    expect(await run("Edit", edit, WORKTREE)).toEqual(ALLOWED);
  });

  it("denies a worker writing data/mcp.json from its worktree", async () => {
    access = workerAccess();
    expect(await run("Write", { file_path: "../../../mcp.json", content: "{}" }, WORKTREE)).toEqual(
      DATA_DENIED,
    );
  });

  it("confines worker writes outside the data directory", async () => {
    access = workerAccess();
    expect(await run("Write", { file_path: "/etc/x", content: "x" }, WORKTREE)).toEqual(
      DATA_DENIED,
    );
    expect(await run("Write", { file_path: "/tmp/scratch.txt", content: "x" }, WORKTREE)).toEqual(
      ALLOWED,
    );
  });

  it("denies a symlink whose target canonicalizes into data/state", async () => {
    access = workerAccess();
    expect(
      await run("Write", { file_path: "link-state/roles.json", content: "x" }, WORKTREE),
    ).toEqual(DATA_DENIED);
    expect(await run("Read", { file_path: "link-state/roles.json" }, WORKTREE)).toEqual(
      DATA_DENIED,
    );
  });

  it("denies writing under data/plugins even when it is writable", async () => {
    access = { ...workerAccess(), writable: [`${DATA}/plugins`, DATA] };
    expect(await run("Write", { file_path: `${DATA}/plugins/x/index.js`, content: "x" })).toEqual(
      DATA_DENIED,
    );
  });

  it("denies writing data/config.json unless writable names it exactly", async () => {
    access = { ...workerAccess(), writable: [DATA] };
    expect(await run("Write", { file_path: `${DATA}/config.json`, content: "{}" })).toEqual(
      DATA_DENIED,
    );
    access = migrationAccess();
    expect(await run("Write", { file_path: `${DATA}/config.json`, content: "{}" })).toEqual(
      ALLOWED,
    );
  });

  describe("on Windows", () => {
    const WIN_DATA = "E:\\Clack\\data";
    const WIN_CREDENTIALS = `${WIN_DATA}\\credentials`;
    let winHook: HookCallback;

    beforeEach(() => {
      winHook = createCredentialGuard({
        protectedRoots: [WIN_CREDENTIALS],
        dataDir: WIN_DATA,
        access: () => access,
        deps: { realpath },
      }).hooks[0];
    });

    async function runWin(toolName: string, toolInput: unknown) {
      return winHook(inputFor(toolName, toolInput, `${WIN_DATA}\\repositories`), "u", {
        signal: new AbortController().signal,
      });
    }

    it.runIf(process.platform === "win32")(
      "denies a forward-slash Glob pattern into a protected root",
      async () => {
        expect(await runWin("Glob", { pattern: "E:/Clack/data/credentials/*" })).toEqual(DENIED);
      },
    );

    it.runIf(process.platform === "win32")(
      "denies editing config.json spelled in another case when it is not writable",
      async () => {
        access = { ...workerAccess(), writable: [WIN_DATA], confineWrites: false };
        const edit = { old_string: "a", new_string: "b" };
        expect(await runWin("Edit", { file_path: `${WIN_DATA}\\CONFIG.JSON`, ...edit })).toEqual(
          DATA_DENIED,
        );
      },
    );
  });

  it("keeps the credential reason for credential paths", async () => {
    access = workerAccess();
    expect(await run("Write", { file_path: `${SECURE}/auth/x`, content: "x" }, WORKTREE)).toEqual(
      DENIED,
    );
  });
});

describe("createCredentialGuard: whole reads of long PDFs", () => {
  const PDF = `${REPOS}/my-repo/report.pdf`;

  it("denies a whole read of a PDF over the page cap", async () => {
    vi.mocked(pdfPageCountOf).mockReturnValue(120);
    const result = await run("Read", { file_path: PDF });
    const reason = (result as typeof DENIED).hookSpecificOutput.permissionDecisionReason;
    expect((result as typeof DENIED).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(reason).toContain("120 pages");
    expect(reason).toContain("20 pages");
    expect(pdfPageCountOf).toHaveBeenCalledWith(PDF);
  });

  it("allows a ranged read of the same PDF", async () => {
    vi.mocked(pdfPageCountOf).mockReturnValue(120);
    expect(await run("Read", { file_path: PDF, pages: "1-20" })).toEqual(ALLOWED);
  });

  it("allows a whole read of a PDF at the page cap", async () => {
    vi.mocked(pdfPageCountOf).mockReturnValue(30);
    expect(await run("Read", { file_path: PDF })).toEqual(ALLOWED);
  });

  it("allows a whole read when the page count is unknown", async () => {
    vi.mocked(pdfPageCountOf).mockReturnValue(undefined);
    expect(await run("Read", { file_path: PDF })).toEqual(ALLOWED);
  });

  it("leaves Grep on the PDF unaffected", async () => {
    vi.mocked(pdfPageCountOf).mockReturnValue(120);
    expect(await run("Grep", { path: PDF })).toEqual(ALLOWED);
  });
});
