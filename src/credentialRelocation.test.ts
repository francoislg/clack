import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { relocateLegacyCredentials, warnMissingCredentialPaths } from "./credentialRelocation.js";
import { logger } from "./logger.js";
import type { SecureDirDeps } from "./secureDir.js";
import { createFsMocks, type FsMocks, type FsTable, programFs } from "./secureDir.testHelpers.js";

vi.mock("./logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CWD = resolve("/app");
const DATA = join(CWD, "data");
const LEGACY = join(DATA, "auth");
const SECURE = join(CWD, "secure");
const AUTH = join(SECURE, "auth");
/** `<dir>/<rel>` as production builds it: `rel` uses `/`, the result the platform separator. */
const at = (dir: string, rel: string) => join(dir, ...rel.split("/"));

function legacyTable(files: Record<string, string>, secureFiles: Record<string, string> = {}) {
  const table: FsTable = {
    files: new Map(),
    dirs: new Set([CWD, DATA, LEGACY]),
    links: new Map(),
  };
  const addFile = (root: string, name: string, content: string) => {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) table.dirs.add(join(root, ...parts.slice(0, i)));
    table.files.set(join(root, ...parts), content);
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
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
});

describe("relocateLegacyCredentials", () => {
  it("does nothing when data/auth is absent", async () => {
    programFs(fs, { files: new Map(), dirs: new Set([CWD, DATA]), links: new Map() });
    await relocateLegacyCredentials(deps);
    expect(fs.mkdir).not.toHaveBeenCalledWith(AUTH, expect.anything());
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.unlink).not.toHaveBeenCalled();
  });

  it("does nothing on a normal boot after the move", async () => {
    const table = legacyTable({}, { ".env": `K=${at(AUTH, "app.pem")}`, "app.pem": "PEM" });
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
    expect(table.files.get(at(AUTH, ".env"))).toBe(`KEY=${at(AUTH, "github-app.pem")}`);
    expect(JSON.parse(table.files.get(at(AUTH, "github.json")) ?? "")).toEqual({
      privateKeyPath: at(AUTH, "github-app.pem"),
    });
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      at(LEGACY, "MOVED.txt"),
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
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, "slack.json"), Buffer.from("{}"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, "key.pem"), Buffer.from("PEM"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(fs.readFile).toHaveBeenCalledWith(at(AUTH, "slack.json"));
    expect(table.files.get(at(AUTH, "slack.json"))).toBe("{}");
    expect(table.files.has(at(LEGACY, "slack.json"))).toBe(false);
    expect(table.files.has(at(LEGACY, "key.pem"))).toBe(false);
    expect(fs.writeFile).toHaveBeenCalledWith(
      at(LEGACY, "MOVED.txt"),
      expect.stringContaining("CLACK_SECURE_DIR"),
      { mode: 0o644, flag: "wx" },
    );
  });

  it("removes the source of an already-moved identical file", async () => {
    const table = legacyTable({ "slack.json": "same" }, { "slack.json": "same" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      at(AUTH, "slack.json"),
      expect.anything(),
      expect.anything(),
    );
    expect(fs.unlink).toHaveBeenCalledWith(at(LEGACY, "slack.json"));
  });

  it("stops on differing content, naming the file and changing neither copy", async () => {
    const table = legacyTable({ "slack.json": "old" }, { "slack.json": "new" });
    programFs(fs, table);
    await expect(relocateLegacyCredentials(deps)).rejects.toThrow(/slack\.json/);
    expect(fs.unlink).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(table.files.get(at(LEGACY, "slack.json"))).toBe("old");
    expect(table.files.get(at(AUTH, "slack.json"))).toBe("new");
  });

  it("removes a copy that fails verification and keeps the source", async () => {
    const table = legacyTable({ "slack.json": "good" });
    programFs(fs, table);
    fs.writeFile.mockImplementation(async (p) => {
      table.files.set(p, "corrupt");
    });
    await expect(relocateLegacyCredentials(deps)).rejects.toThrow(/slack\.json.*verification/);
    expect(fs.unlink).toHaveBeenCalledWith(at(AUTH, "slack.json"));
    expect(fs.unlink).not.toHaveBeenCalledWith(at(LEGACY, "slack.json"));
    expect(table.files.get(at(LEGACY, "slack.json"))).toBe("good");
    expect(table.files.has(at(AUTH, "slack.json"))).toBe(false);
  });

  it("resumes an interrupted move", async () => {
    const table = legacyTable({ "a.json": "A", "b.json": "B" }, { "a.json": "A" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, "b.json"), Buffer.from("B"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(table.files.has(at(LEGACY, "a.json"))).toBe(false);
    expect(table.files.has(at(LEGACY, "b.json"))).toBe(false);
    expect(table.files.get(at(AUTH, "a.json"))).toBe("A");
    expect(table.files.get(at(AUTH, "b.json"))).toBe("B");
  });

  it("rewrites relative and absolute .env references to moved files", async () => {
    const env = [
      "GOOGLE_APPLICATION_CREDENTIALS=data/auth/sa.json",
      `OTHER=${CWD}/data/auth/sa.json`,
      'DOT="./data/auth/sa.json"',
      "MISSING=data/auth/gone.json",
      "FOREIGN=/elsewhere/data/auth/sa.json",
    ].join("\n");
    const table = legacyTable({ ".env": env, "sa.json": "{}" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    const expected = [
      `GOOGLE_APPLICATION_CREDENTIALS=${at(AUTH, "sa.json")}`,
      `OTHER=${at(AUTH, "sa.json")}`,
      `DOT="${at(AUTH, "sa.json")}"`,
      "MISSING=data/auth/gone.json",
      "FOREIGN=/elsewhere/data/auth/sa.json",
    ].join("\n");
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, ".env"), expected, { mode: 0o600 });
  });

  it("rewrites a relative .env value that resolves into data/auth from the MCP cwd", async () => {
    const table = legacyTable({ ".env": "GOOGLE_APPLICATION_CREDENTIALS=../auth/gcloud-sa.json" });
    table.files.set(at(LEGACY, "gcloud-sa.json"), "{}");
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(table.files.get(at(AUTH, ".env"))).toBe(
      `GOOGLE_APPLICATION_CREDENTIALS=${at(AUTH, "gcloud-sa.json")}`,
    );
  });

  it("still rewrites a data/auth spelling", async () => {
    programFs(fs, legacyTable({}, { ".env": "K=data/auth/x.json", "x.json": "{}" }));
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, ".env"), `K=${at(AUTH, "x.json")}`, {
      mode: 0o600,
    });
  });

  it("leaves a relative value outside data/auth, comments and other lines untouched", async () => {
    const env = [
      "# CREDS=../auth/sa.json",
      "OTHER=./relative/elsewhere.json",
      "PLAIN=value",
      "",
    ].join("\n");
    programFs(fs, legacyTable({}, { ".env": env, "sa.json": "{}" }));
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("keeps the quotes and the rest of the file byte-identical when rewriting", async () => {
    const env = [
      "# service account",
      `GOOGLE_APPLICATION_CREDENTIALS="../auth/sa.json"`,
      "SINGLE='../auth/sa.json' # inline",
      "PLAIN=value\r",
      "",
    ].join("\n");
    const table = legacyTable({}, { ".env": env, "sa.json": "{}" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(table.files.get(at(AUTH, ".env"))).toBe(
      [
        "# service account",
        `GOOGLE_APPLICATION_CREDENTIALS="${at(AUTH, "sa.json")}"`,
        `SINGLE='${at(AUTH, "sa.json")}' # inline`,
        "PLAIN=value\r",
        "",
      ].join("\n"),
    );
  });

  it("writes nothing on a second run", async () => {
    const table = legacyTable(
      {},
      { ".env": "A=../auth/sa.json\nB=data/auth/sa.json", "sa.json": "{}" },
    );
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    fs.writeFile.mockClear();
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("updates a process env variable only when it held the old value", async () => {
    deps.env = {
      STALE: "../auth/sa.json",
      OVERRIDDEN: "/custom/sa.json",
      UNRELATED: "keep",
    };
    const env = "STALE=../auth/sa.json\nOVERRIDDEN=../auth/sa.json\nABSENT=../auth/sa.json";
    programFs(fs, legacyTable({}, { ".env": env, "sa.json": "{}" }));
    await relocateLegacyCredentials(deps);
    expect(deps.env).toEqual({
      STALE: at(AUTH, "sa.json"),
      OVERRIDDEN: "/custom/sa.json",
      UNRELATED: "keep",
    });
    const logged = vi.mocked(logger.info).mock.calls.map(([message]) => String(message));
    expect(logged.some((message) => message.includes("STALE"))).toBe(true);
    expect(logged.some((message) => message.includes("sa.json"))).toBe(false);
  });

  it("rewrites a relative github.json privateKeyPath", async () => {
    const github = JSON.stringify({ appId: 1, privateKeyPath: "data/auth/app.pem" });
    const table = legacyTable({ "github.json": github, "app.pem": "PEM" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(JSON.parse(table.files.get(at(AUTH, "github.json")) ?? "")).toEqual({
      appId: 1,
      privateKeyPath: at(AUTH, "app.pem"),
    });
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, "github.json"), expect.any(String), {
      mode: 0o600,
    });
  });

  it("rewrites an absolute github.json privateKeyPath", async () => {
    const github = JSON.stringify({ privateKeyPath: `${CWD}/data/auth/app.pem` });
    const table = legacyTable({ "github.json": github, "app.pem": "PEM" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(JSON.parse(table.files.get(at(AUTH, "github.json")) ?? "")).toEqual({
      privateKeyPath: at(AUTH, "app.pem"),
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
    expect(table.files.get(at(AUTH, ".env"))).toBe(
      `SSH_KEY=${at(AUTH, "ssh/id_rsa")}\nGONE=data/auth/ssh/missing`,
    );
    expect(JSON.parse(table.files.get(at(AUTH, "github.json")) ?? "")).toEqual({
      privateKeyPath: at(AUTH, "ssh/id_rsa"),
    });
  });

  it("leaves references whose target was not moved", async () => {
    const github = JSON.stringify({ privateKeyPath: "data/auth/app.pem" });
    const table = legacyTable({ "github.json": github, ".env": "K=data/auth/app.pem" });
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(table.files.get(at(AUTH, "github.json"))).toBe(github);
    expect(table.files.get(at(AUTH, ".env"))).toBe("K=data/auth/app.pem");
    expect(fs.writeFile).not.toHaveBeenCalledWith(at(AUTH, "github.json"), expect.any(String), {
      mode: 0o600,
    });
    expect(fs.writeFile).not.toHaveBeenCalledWith(at(AUTH, ".env"), expect.any(String), {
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
    expect(fs.mkdir).toHaveBeenCalledWith(at(AUTH, "ssh"), { recursive: true, mode: 0o700 });
    expect(fs.writeFile).toHaveBeenCalledWith(at(AUTH, "ssh/id_rsa"), Buffer.from("PRIVATE"), {
      mode: 0o600,
      flag: "wx",
    });
    expect(table.files.get(at(AUTH, "ssh/id_rsa.pub"))).toBe("PUBLIC");
    expect(table.files.has(at(LEGACY, "ssh/id_rsa"))).toBe(false);
    expect(table.files.has(at(LEGACY, "ssh/id_rsa.pub"))).toBe(false);
    expect(table.files.get(at(LEGACY, "ssh/.gitkeep"))).toBe("");
    expect(table.dirs.has(at(LEGACY, "ssh"))).toBe(true);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      at(LEGACY, "ssh/MOVED.txt"),
      expect.anything(),
      expect.anything(),
    );
    expect(fs.writeFile).toHaveBeenCalledWith(
      at(LEGACY, "MOVED.txt"),
      expect.anything(),
      expect.anything(),
    );
  });

  it("stops on a nested conflict, naming the relative path and changing neither copy", async () => {
    const table = legacyTable({ "ssh/id_rsa": "old" }, { "ssh/id_rsa": "new" });
    programFs(fs, table);
    await expect(relocateLegacyCredentials(deps)).rejects.toThrow(/"ssh[\\/]id_rsa"/);
    expect(fs.unlink).not.toHaveBeenCalled();
    expect(table.files.get(at(LEGACY, "ssh/id_rsa"))).toBe("old");
    expect(table.files.get(at(AUTH, "ssh/id_rsa"))).toBe("new");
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
    expect(table.files.get(at(LEGACY, "github.example.json"))).toBe("{}");
    expect(table.files.get(at(LEGACY, ".env.example"))).toBe("K=V");
  });

  it("skips symlinks", async () => {
    const table = legacyTable({ "slack.json": "{}" });
    table.links.set(at(LEGACY, "linked.pem"), resolve("/elsewhere/key.pem"));
    table.links.set(at(LEGACY, "linked-dir"), resolve("/elsewhere/dir"));
    programFs(fs, table);
    await relocateLegacyCredentials(deps);
    expect(fs.readFile).not.toHaveBeenCalledWith(at(LEGACY, "linked.pem"));
    expect(fs.readdir).not.toHaveBeenCalledWith(at(LEGACY, "linked-dir"));
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      at(AUTH, "linked.pem"),
      expect.anything(),
      expect.anything(),
    );
    expect(fs.unlink).not.toHaveBeenCalledWith(at(LEGACY, "linked.pem"));
  });

  it("logs each skipped symlink by its relative path", async () => {
    const table = legacyTable({ "ssh/id_rsa": "PRIVATE" });
    table.links.set(at(LEGACY, "linked.pem"), resolve("/elsewhere/key.pem"));
    table.links.set(at(LEGACY, "ssh/linked-key"), resolve("/elsewhere/key"));
    programFs(fs, table);
    vi.mocked(logger.warn).mockClear();
    await relocateLegacyCredentials(deps);
    const warnings = vi.mocked(logger.warn).mock.calls.map(([message]) => String(message));
    expect(warnings).toEqual([
      expect.stringMatching(/data\/auth\/linked\.pem.*left in place.*not loaded from there/),
      expect.stringMatching(/data\/auth\/ssh[\\/]linked-key.*left in place.*not loaded from there/),
    ]);
  });

  it("does not rewrite an existing pointer file", async () => {
    programFs(fs, legacyTable({ "slack.json": "{}", "MOVED.txt": "pointer" }));
    await relocateLegacyCredentials(deps);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      at(LEGACY, "MOVED.txt"),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("warnMissingCredentialPaths", () => {
  function warnings(): string[] {
    return vi.mocked(logger.warn).mock.calls.map(([message]) => String(message));
  }

  it("warns with the key and resolved paths for a missing credential file", async () => {
    programFs(fs, legacyTable({}, { ".env": "GOOGLE_APPLICATION_CREDENTIALS=../auth/sa.json" }));
    await warnMissingCredentialPaths(deps);
    expect(warnings()).toEqual([
      `Credential path GOOGLE_APPLICATION_CREDENTIALS points at a missing file: ${at(LEGACY, "sa.json")} or ${resolve("/auth/sa.json")}`,
    ]);
  });

  it("logs and resolves when the credentials .env can't be read", async () => {
    programFs(fs, legacyTable({}, {}));
    fs.readFile.mockRejectedValue(
      Object.assign(new Error("permission denied"), { code: "EACCES" }),
    );
    await expect(warnMissingCredentialPaths(deps)).resolves.toBeUndefined();
    expect(warnings()).toEqual([
      "Could not check credential paths in the credentials .env: permission denied",
    ]);
  });

  it("warns for a missing absolute path matched by its extension", async () => {
    programFs(fs, legacyTable({}, { ".env": `SIGNING=${at(AUTH, "gone.pem")}` }));
    await warnMissingCredentialPaths(deps);
    expect(warnings()).toEqual([
      `Credential path SIGNING points at a missing file: ${at(AUTH, "gone.pem")}`,
    ]);
  });

  it("stays silent for existing paths, URLs and non-path values", async () => {
    const env = [
      `GOOGLE_APPLICATION_CREDENTIALS=${at(AUTH, "sa.json")}`,
      "RELATIVE_CREDENTIALS=../../secure/auth/sa.json",
      "SCHEMA_URL=https://example.com/schema.json",
      "API_TOKEN=not-a-path",
      "CACHE_DIR=data",
      "NOTES=some/thing",
    ].join("\n");
    programFs(fs, legacyTable({}, { ".env": env, "sa.json": "{}" }));
    await warnMissingCredentialPaths(deps);
    expect(warnings()).toEqual([]);
  });

  it("does nothing without a .env", async () => {
    programFs(fs, legacyTable({}, { "slack.json": "{}" }));
    await warnMissingCredentialPaths(deps);
    expect(warnings()).toEqual([]);
  });
});
