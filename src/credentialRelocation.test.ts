import { beforeEach, describe, expect, it, vi } from "vitest";
import { relocateLegacyCredentials } from "./credentialRelocation.js";
import { logger } from "./logger.js";
import type { SecureDirDeps } from "./secureDir.js";
import { createFsMocks, type FsMocks, type FsTable, programFs } from "./secureDir.testHelpers.js";

vi.mock("./logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CWD = "/app";
const LEGACY = "/app/data/auth";
const SECURE = "/app/secure";
const AUTH = "/app/secure/auth";

function legacyTable(files: Record<string, string>, secureFiles: Record<string, string> = {}) {
  const table: FsTable = {
    files: new Map(),
    dirs: new Set(["/app", "/app/data", LEGACY]),
    links: new Map(),
  };
  const addFile = (root: string, name: string, content: string) => {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) table.dirs.add(`${root}/${parts.slice(0, i).join("/")}`);
    table.files.set(`${root}/${name}`, content);
  };
  for (const [name, content] of Object.entries(files)) addFile(LEGACY, name, content);
  if (Object.keys(secureFiles).length > 0) {
    table.dirs.add(SECURE);
    table.dirs.add(AUTH);
  }
  for (const [name, content] of Object.entries(secureFiles)) addFile(AUTH, name, content);
  return table;
}

let fs: FsMocks;
let deps: SecureDirDeps;

beforeEach(() => {
  fs = createFsMocks();
  deps = { env: {}, cwd: CWD, fs };
});

describe("relocateLegacyCredentials", () => {
  it("does nothing when data/auth is absent", async () => {
    programFs(fs, { files: new Map(), dirs: new Set(["/app", "/app/data"]), links: new Map() });
    await relocateLegacyCredentials(deps);
    expect(fs.mkdir).not.toHaveBeenCalledWith(AUTH, expect.anything());
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
  });

  it("does nothing on a normal boot after the move", async () => {
    const table = legacyTable({}, { ".env": `K=${AUTH}/app.pem`, "app.pem": "PEM" });
    table.dirs.delete(LEGACY);
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
  });

  it.each([
    ["empty", true],
    ["absent", false],
  ])("finishes the rewrite after a crash that left data/auth %s", async (_label, keepLegacy) => {
    const github = JSON.stringify({ privateKeyPath: "data/auth/github-app.pem" });
    const table = legacyTable(
      {},
      { ".env": "KEY=data/auth/github-app.pem", "github.json": github, "github-app.pem": "PEM" },
    );
    if (!keepLegacy) table.dirs.delete(LEGACY);
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(table.files.get(`${AUTH}/.env`)).toBe(`KEY=${AUTH}/github-app.pem`);
    expect(JSON.parse(table.files.get(`${AUTH}/github.json`) ?? "")).toEqual({
      privateKeyPath: `${AUTH}/github-app.pem`,
    });
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      `${LEGACY}/MOVED.txt`,
      expect.anything(),
      expect.anything(),
    );
  });

  it("does nothing when data/auth holds only the pointer file", async () => {
    programFs(fs, legacyTable({ "MOVED.txt": "pointer" }));
    await relocateLegacyCredentials(deps);
    expect(fs.mkdir).not.toHaveBeenCalledWith(AUTH, expect.anything());
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("moves each file with 0600, verifies, removes the source and leaves a pointer", async () => {
    const table = legacyTable({ "slack.json": "{}", "key.pem": "PEM" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).toHaveBeenCalledWith(`${AUTH}/slack.json`, Buffer.from("{}"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(fs.writeFile).toHaveBeenCalledWith(`${AUTH}/key.pem`, Buffer.from("PEM"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(fs.readFile).toHaveBeenCalledWith(`${AUTH}/slack.json`);
    expect(table.files.get(`${AUTH}/slack.json`)).toBe("{}");
    expect(table.files.has(`${LEGACY}/slack.json`)).toBe(false);
    expect(table.files.has(`${LEGACY}/key.pem`)).toBe(false);
    expect(fs.writeFile).toHaveBeenCalledWith(
      `${LEGACY}/MOVED.txt`,
      expect.stringContaining("CLACK_SECURE_DIR"),
      { mode: 0o644, flag: "wx" },
    );
  });

  it("removes the source of an already-moved identical file", async () => {
    const table = legacyTable({ "slack.json": "same" }, { "slack.json": "same" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      `${AUTH}/slack.json`,
      expect.anything(),
      expect.anything(),
    );
    expect(fs.unlink).toHaveBeenCalledWith(`${LEGACY}/slack.json`);
  });

  it("stops on differing content, naming the file and changing neither copy", async () => {
    const table = legacyTable({ "slack.json": "old" }, { "slack.json": "new" });
    programFs(fs, table);
    await expect(relocateLegacyCredentials(deps)).rejects.toThrow(/slack\.json/);
    expect(fs.unlink).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(table.files.get(`${LEGACY}/slack.json`)).toBe("old");
    expect(table.files.get(`${AUTH}/slack.json`)).toBe("new");
  });

  it("removes a copy that fails verification and keeps the source", async () => {
    const table = legacyTable({ "slack.json": "good" });
    programFs(fs, table);
    fs.writeFile.mockImplementation(async (p) => {
      table.files.set(p, "corrupt");
    });
    await expect(relocateLegacyCredentials(deps)).rejects.toThrow(/slack\.json.*verification/);
    expect(fs.unlink).toHaveBeenCalledWith(`${AUTH}/slack.json`);
    expect(fs.unlink).not.toHaveBeenCalledWith(`${LEGACY}/slack.json`);
    expect(table.files.get(`${LEGACY}/slack.json`)).toBe("good");
    expect(table.files.has(`${AUTH}/slack.json`)).toBe(false);
  });

  it("resumes an interrupted move", async () => {
    const table = legacyTable({ "a.json": "A", "b.json": "B" }, { "a.json": "A" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).toHaveBeenCalledWith(`${AUTH}/b.json`, Buffer.from("B"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(table.files.has(`${LEGACY}/a.json`)).toBe(false);
    expect(table.files.has(`${LEGACY}/b.json`)).toBe(false);
    expect(table.files.get(`${AUTH}/a.json`)).toBe("A");
    expect(table.files.get(`${AUTH}/b.json`)).toBe("B");
  });

  it("rewrites relative and absolute .env references to moved files", async () => {
    const env = [
      "GOOGLE_APPLICATION_CREDENTIALS=data/auth/sa.json",
      "OTHER=/app/data/auth/sa.json",
      'DOT="./data/auth/sa.json"',
      "MISSING=data/auth/gone.json",
      "FOREIGN=/elsewhere/data/auth/sa.json",
    ].join("\n");
    const table = legacyTable({ ".env": env, "sa.json": "{}" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    const expected = [
      `GOOGLE_APPLICATION_CREDENTIALS=${AUTH}/sa.json`,
      `OTHER=${AUTH}/sa.json`,
      `DOT="${AUTH}/sa.json"`,
      "MISSING=data/auth/gone.json",
      "FOREIGN=/elsewhere/data/auth/sa.json",
    ].join("\n");
    expect(fs.writeFile).toHaveBeenCalledWith(`${AUTH}/.env`, expected, { mode: 0o600 });
  });

  it("rewrites a relative github.json privateKeyPath", async () => {
    const github = JSON.stringify({ appId: 1, privateKeyPath: "data/auth/app.pem" });
    const table = legacyTable({ "github.json": github, "app.pem": "PEM" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(JSON.parse(table.files.get(`${AUTH}/github.json`) ?? "")).toEqual({
      appId: 1,
      privateKeyPath: `${AUTH}/app.pem`,
    });
    expect(fs.writeFile).toHaveBeenCalledWith(`${AUTH}/github.json`, expect.any(String), {
      mode: 0o600,
    });
  });

  it("rewrites an absolute github.json privateKeyPath", async () => {
    const github = JSON.stringify({ privateKeyPath: "/app/data/auth/app.pem" });
    const table = legacyTable({ "github.json": github, "app.pem": "PEM" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(JSON.parse(table.files.get(`${AUTH}/github.json`) ?? "")).toEqual({
      privateKeyPath: `${AUTH}/app.pem`,
    });
  });

  it("rewrites .env and github.json references to a file in a subdirectory", async () => {
    const github = JSON.stringify({ privateKeyPath: "data/auth/ssh/id_rsa" });
    const table = legacyTable({
      ".env": "SSH_KEY=data/auth/ssh/id_rsa\nGONE=data/auth/ssh/missing",
      "github.json": github,
      "ssh/id_rsa": "PRIVATE",
    });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(table.files.get(`${AUTH}/.env`)).toBe(
      `SSH_KEY=${AUTH}/ssh/id_rsa\nGONE=data/auth/ssh/missing`,
    );
    expect(JSON.parse(table.files.get(`${AUTH}/github.json`) ?? "")).toEqual({
      privateKeyPath: `${AUTH}/ssh/id_rsa`,
    });
  });

  it("leaves references whose target was not moved", async () => {
    const github = JSON.stringify({ privateKeyPath: "data/auth/app.pem" });
    const table = legacyTable({ "github.json": github, ".env": "K=data/auth/app.pem" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(table.files.get(`${AUTH}/github.json`)).toBe(github);
    expect(table.files.get(`${AUTH}/.env`)).toBe("K=data/auth/app.pem");
    expect(fs.writeFile).not.toHaveBeenCalledWith(`${AUTH}/github.json`, expect.any(String), {
      mode: 0o600,
    });
    expect(fs.writeFile).not.toHaveBeenCalledWith(`${AUTH}/.env`, expect.any(String), {
      mode: 0o600,
    });
  });

  it("moves files in subdirectories, recreating each subdirectory 0700", async () => {
    const table = legacyTable({
      "slack.json": "{}",
      "ssh/id_rsa": "PRIVATE",
      "ssh/id_rsa.pub": "PUBLIC",
      "ssh/.gitkeep": "",
    });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.mkdir).toHaveBeenCalledWith(`${AUTH}/ssh`, { recursive: true, mode: 0o700 });
    expect(fs.writeFile).toHaveBeenCalledWith(`${AUTH}/ssh/id_rsa`, Buffer.from("PRIVATE"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(table.files.get(`${AUTH}/ssh/id_rsa.pub`)).toBe("PUBLIC");
    expect(table.files.has(`${LEGACY}/ssh/id_rsa`)).toBe(false);
    expect(table.files.has(`${LEGACY}/ssh/id_rsa.pub`)).toBe(false);
    expect(table.files.get(`${LEGACY}/ssh/.gitkeep`)).toBe("");
    expect(table.dirs.has(`${LEGACY}/ssh`)).toBe(true);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      `${LEGACY}/ssh/MOVED.txt`,
      expect.anything(),
      expect.anything(),
    );
    expect(fs.writeFile).toHaveBeenCalledWith(
      `${LEGACY}/MOVED.txt`,
      expect.anything(),
      expect.anything(),
    );
  });

  it("stops on a nested conflict, naming the relative path and changing neither copy", async () => {
    const table = legacyTable({ "ssh/id_rsa": "old" }, { "ssh/id_rsa": "new" });
    programFs(fs, table);
    await expect(relocateLegacyCredentials(deps)).rejects.toThrow(/"ssh\/id_rsa"/);
    expect(fs.unlink).not.toHaveBeenCalled();
    expect(table.files.get(`${LEGACY}/ssh/id_rsa`)).toBe("old");
    expect(table.files.get(`${AUTH}/ssh/id_rsa`)).toBe("new");
  });

  it("leaves .gitkeep and example templates in place", async () => {
    const table = legacyTable({
      ".gitkeep": "",
      "github.example.json": "{}",
      ".env.example": "K=V",
      "ssh/.gitkeep": "",
    });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
    expect(table.files.get(`${LEGACY}/github.example.json`)).toBe("{}");
    expect(table.files.get(`${LEGACY}/.env.example`)).toBe("K=V");
  });

  it("skips symlinks", async () => {
    const table = legacyTable({ "slack.json": "{}" });
    table.links.set(`${LEGACY}/linked.pem`, "/elsewhere/key.pem");
    table.links.set(`${LEGACY}/linked-dir`, "/elsewhere/dir");
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.readFile).not.toHaveBeenCalledWith(`${LEGACY}/linked.pem`);
    expect(fs.readdir).not.toHaveBeenCalledWith(`${LEGACY}/linked-dir`);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      `${AUTH}/linked.pem`,
      expect.anything(),
      expect.anything(),
    );
    expect(fs.unlink).not.toHaveBeenCalledWith(`${LEGACY}/linked.pem`);
  });

  it("logs each skipped symlink by its relative path", async () => {
    const table = legacyTable({ "ssh/id_rsa": "PRIVATE" });
    table.links.set(`${LEGACY}/linked.pem`, "/elsewhere/key.pem");
    table.links.set(`${LEGACY}/ssh/linked-key`, "/elsewhere/key");
    programFs(fs, table);
    vi.mocked(logger.warn).mockClear();
    await relocateLegacyCredentials(deps);
    const warnings = vi.mocked(logger.warn).mock.calls.map(([message]) => String(message));
    expect(warnings).toEqual([
      expect.stringMatching(/data\/auth\/linked\.pem.*left in place.*not loaded from there/),
      expect.stringMatching(/data\/auth\/ssh\/linked-key.*left in place.*not loaded from there/),
    ]);
  });

  it("does not rewrite an existing pointer file", async () => {
    programFs(fs, legacyTable({ "slack.json": "{}", "MOVED.txt": "pointer" }));
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      `${LEGACY}/MOVED.txt`,
      expect.anything(),
      expect.anything(),
    );
  });
});
