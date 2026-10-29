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

const DATA = "/srv/data";
const REPOS = `${DATA}/repositories`;
const DEFAULTS = `${DATA}/default_configuration`;
const SKILLS = `${DATA}/skill-plugins`;
const CONFIGURATION = `${DATA}/configuration`;
const DOWNLOADS = `${DATA}/downloads`;
const CACHE = `${DATA}/cache/files`;
const WORKTREE = `${DATA}/worktrees/repo/worker-1`;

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
      readable: [REPOS, DEFAULTS, SKILLS, `${DOWNLOADS}/sess-1`],
      readableFiles: [CACHE],
      writable: [`${DOWNLOADS}/sess-1`],
      confineWrites: false,
    });
  });
});

describe("workerDataAccess", () => {
  it("confines writes to the worktree, the session downloads folder and the temp dir", () => {
    expect(
      workerDataAccess({ worktreePath: WORKTREE, sessionId: "s", extraReadable: ["/x"] }),
    ).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, WORKTREE, `${DOWNLOADS}/s`, "/x"],
      readableFiles: [],
      writable: [WORKTREE, `${DOWNLOADS}/s`, "/tmp"],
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
      recordingsDir: "/srv/data/tester/../tester/recordings",
    });
    expect(access.readable).toEqual([
      REPOS,
      DEFAULTS,
      SKILLS,
      WORKTREE,
      `${DOWNLOADS}/s`,
      `${DATA}/tester/recordings`,
    ]);
    expect(access.writable).toEqual([WORKTREE, `${DOWNLOADS}/s`, "/tmp"]);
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
    vi.spyOn(process, "cwd").mockReturnValue("/srv");
    expect(migrationDataAccess(["data/configuration/user/a.md", "/abs/b.md"])).toEqual({
      readable: [REPOS, DEFAULTS, SKILLS, CONFIGURATION, `${CONFIGURATION}/user/a.md`, "/abs/b.md"],
      readableFiles: [],
      writable: [CONFIGURATION, `${CONFIGURATION}/user/a.md`, "/abs/b.md"],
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
