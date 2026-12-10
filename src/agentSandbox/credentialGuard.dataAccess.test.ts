import { join, resolve, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCacheDir,
  getConfigurationDir,
  getDataDir,
  getDefaultConfigurationDir,
  getDownloadsDir,
  getRepositoriesDir,
} from "../config.js";
import {
  baseReadable,
  bashAllowedDataPaths,
  defaultDataAccess,
  migrationDataAccess,
  queryDataAccess,
  testerDataAccess,
  workerDataAccess,
} from "./credentialGuard.js";

vi.mock("node:os", () => ({ tmpdir: () => "/tmp" }));
vi.mock("../config.js", () => ({
  getCacheDir: vi.fn(),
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

beforeEach(() => {
  vi.mocked(getDataDir).mockReturnValue(DATA);
  vi.mocked(getRepositoriesDir).mockReturnValue(REPOS);
  vi.mocked(getDefaultConfigurationDir).mockReturnValue(DEFAULTS);
  vi.mocked(getConfigurationDir).mockReturnValue(CONFIGURATION);
  vi.mocked(getDownloadsDir).mockReturnValue(DOWNLOADS);
  vi.mocked(getCacheDir).mockReturnValue(CACHE);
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
  it("opens the session's own downloads folder and the Slack file cache by path", () => {
    expect(queryDataAccess("sess-1")).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, join(DOWNLOADS, "sess-1")],
      readableFiles: [CACHE],
      writable: [join(DOWNLOADS, "sess-1")],
      confineWrites: false,
    });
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
