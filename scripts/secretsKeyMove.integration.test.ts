import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const deploy = readFileSync(new URL("./gce-deploy.sh", import.meta.url), "utf8").replaceAll(
  "\r\n",
  "\n",
);

const extractScript = (): string => {
  const start = "cat <<'KEYMOVE'\n";
  const from = deploy.indexOf(start);
  if (from === -1) throw new Error("KEYMOVE heredoc not found");
  const to = deploy.indexOf("\nKEYMOVE", from + start.length);
  if (to === -1) throw new Error("KEYMOVE terminator not found");
  return deploy.slice(from + start.length, to) + "\n";
};

const script = extractScript();
const KEY = "abc123def456";
// Windows reports every writable file as 0o666: it has no POSIX permission bits.
const KEY_FILE_MODE = process.platform === "win32" ? 0o666 : 0o600;
// Node has no uid/gid on Windows; ask the bash that runs the script for its own ids.
const OWNER =
  process.getuid && process.getgid
    ? `${process.getuid()}:${process.getgid()}`
    : spawnSync("bash", ["-c", 'printf "%s:%s" "$(id -u)" "$(id -g)"'], { encoding: "utf8" })
        .stdout;

describe("secrets key move script", () => {
  let root: string;
  let auth: string;
  let envFile: string;
  let keyFile: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "secrets-key-move-"));
    auth = join(root, "auth");
    mkdirSync(auth);
    envFile = join(auth, ".env");
    keyFile = join(auth, "secrets-key");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (mode: "check" | "apply") =>
    spawnSync("bash", ["-s", "--", mode, auth, OWNER], {
      input: script,
      encoding: "utf8",
    });

  const OTHER_LINES = "# a comment\nCLACK_SECRETS_KEY_FILE=x\nSLACK_TOKEN=xoxb\n";

  it("does nothing without a key line", () => {
    writeFileSync(envFile, OTHER_LINES);
    const result = run("apply");
    expect(result.status).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(OTHER_LINES);
    expect(existsSync(keyFile)).toBe(false);
  });

  it("moves an exported, quoted key into secrets-key and removes only its line", () => {
    writeFileSync(
      envFile,
      `# a comment\nexport CLACK_SECRETS_KEY="${KEY}"\nCLACK_SECRETS_KEY_FILE=x\nSLACK_TOKEN=xoxb\n`,
    );
    const result = run("apply");
    expect(result.status).toBe(0);
    expect(readFileSync(keyFile, "utf8")).toBe(`${KEY}\n`);
    expect(statSync(keyFile).mode & 0o777).toBe(KEY_FILE_MODE);
    expect(readFileSync(envFile, "utf8")).toBe(OTHER_LINES);
  });

  it("removes the line when secrets-key already holds the same value", () => {
    writeFileSync(keyFile, `${KEY}\n`);
    writeFileSync(envFile, `CLACK_SECRETS_KEY=${KEY}\n${OTHER_LINES}`);
    const result = run("apply");
    expect(result.status).toBe(0);
    expect(readFileSync(keyFile, "utf8")).toBe(`${KEY}\n`);
    expect(readFileSync(envFile, "utf8")).toBe(OTHER_LINES);
  });

  it("fails and changes nothing when secrets-key holds a different value", () => {
    const env = `CLACK_SECRETS_KEY=${KEY}\n${OTHER_LINES}`;
    writeFileSync(keyFile, "other\n");
    writeFileSync(envFile, env);
    const result = run("apply");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Secrets key conflict");
    expect(readFileSync(keyFile, "utf8")).toBe("other\n");
    expect(readFileSync(envFile, "utf8")).toBe(env);
  });

  it("never changes files in check mode", () => {
    const env = `CLACK_SECRETS_KEY=${KEY}\n${OTHER_LINES}`;
    writeFileSync(envFile, env);
    const result = run("check");
    expect(result.status).toBe(0);
    expect(existsSync(keyFile)).toBe(false);
    expect(readFileSync(envFile, "utf8")).toBe(env);
  });

  it("fails on two key lines", () => {
    const env = `CLACK_SECRETS_KEY=${KEY}\nCLACK_SECRETS_KEY=${KEY}\n`;
    writeFileSync(envFile, env);
    const result = run("apply");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("appears more than once");
    expect(existsSync(keyFile)).toBe(false);
    expect(readFileSync(envFile, "utf8")).toBe(env);
  });
});
