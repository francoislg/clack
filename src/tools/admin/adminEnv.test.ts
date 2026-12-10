import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { isValidEnvKey, listEnvKeys, setEnvVar } from "./envFile.js";

vi.mock("node:fs", () => ({
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));
vi.mock("../../secureDir.js", () => ({ getAuthDirSync: () => "/secure/auth" }));

const AUTH_DIR = join("/secure/auth");
const ENV_PATH = join(AUTH_DIR, ".env");

beforeEach(() => {
  vi.clearAllMocks();
});

/** Programs the mocked fs: the auth dir exists, and `.env` holds `content` (absent when null). */
function givenEnvFile(content: string | null): void {
  vi.mocked(existsSync).mockImplementation((p) =>
    String(p) === ENV_PATH ? content !== null : String(p) === AUTH_DIR,
  );
  vi.mocked(readFileSync).mockReturnValue(content ?? "");
}

function writtenContent(): string {
  const calls = vi.mocked(writeFileSync).mock.calls;
  assert.equal(calls.length, 1);
  const [path, content, options] = calls[0];
  assert.equal(path, ENV_PATH);
  assert.deepEqual(options, { encoding: "utf-8", mode: 0o600 });
  return String(content);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("isValidEnvKey", () => {
  it("accepts valid keys", () => {
    assert.ok(isValidEnvKey("API_KEY"));
    assert.ok(isValidEnvKey("LINEAR_API_TOKEN"));
    assert.ok(isValidEnvKey("A"));
    assert.ok(isValidEnvKey("FOO123"));
  });

  it("rejects invalid keys", () => {
    assert.ok(!isValidEnvKey("lowercase"));
    assert.ok(!isValidEnvKey("has space"));
    assert.ok(!isValidEnvKey("123START"));
    assert.ok(!isValidEnvKey("HAS=EQUALS"));
    assert.ok(!isValidEnvKey(""));
    assert.ok(!isValidEnvKey("a_b"));
  });
});

describe("setEnvVar", () => {
  beforeEach(() => {
    givenEnvFile("EXISTING_KEY=old_value\n# a comment\nANOTHER=123\n");
  });

  it("reads the .env in the credentials directory", () => {
    setEnvVar("NEW_KEY", "new_value");
    assert.deepEqual(vi.mocked(readFileSync).mock.calls, [[ENV_PATH, "utf-8"]]);
  });

  it("adds a new key", () => {
    const result = setEnvVar("NEW_KEY", "new_value");
    assert.equal(result.action, "added");
    const content = writtenContent();
    assert.ok(content.startsWith("EXISTING_KEY=old_value\n# a comment\nANOTHER=123\n"));
    assert.ok(content.endsWith("NEW_KEY=new_value\n"));
  });

  it("updates an existing key", () => {
    const result = setEnvVar("EXISTING_KEY", "updated_value");
    assert.equal(result.action, "updated");
    assert.equal(writtenContent(), "EXISTING_KEY=updated_value\n# a comment\nANOTHER=123\n");
  });

  it("deletes a key with empty value", () => {
    const result = setEnvVar("EXISTING_KEY", "");
    assert.equal(result.action, "deleted");
    assert.equal(writtenContent(), "# a comment\nANOTHER=123\n");
  });

  it("deletes a key with omitted value", () => {
    const result = setEnvVar("ANOTHER");
    assert.equal(result.action, "deleted");
    assert.equal(writtenContent(), "EXISTING_KEY=old_value\n# a comment\n");
  });

  it("returns not_found when deleting non-existent key", () => {
    const result = setEnvVar("NONEXISTENT", "");
    assert.equal(result.action, "not_found");
    assert.equal(vi.mocked(writeFileSync).mock.calls.length, 0);
  });

  it("creates .env file if missing", () => {
    givenEnvFile(null);
    const result = setEnvVar("FRESH_KEY", "fresh_value");
    assert.equal(result.action, "added");
    assert.equal(writtenContent(), "FRESH_KEY=fresh_value\n");
  });

  it("creates the credentials directory 0700 when missing", () => {
    vi.mocked(existsSync).mockReturnValue(false);
    setEnvVar("FRESH_KEY", "fresh_value");
    assert.deepEqual(vi.mocked(mkdirSync).mock.calls, [
      [AUTH_DIR, { recursive: true, mode: 0o700 }],
    ]);
  });

  it("never returns the value in the result", () => {
    const result = setEnvVar("SECRET_KEY", "super_secret_value");
    assert.ok(!JSON.stringify(result).includes("super_secret_value"));
  });
});

describe("listEnvKeys", () => {
  it("lists key names only", () => {
    givenEnvFile("API_KEY=secret123\nDB_HOST=localhost\n");
    assert.deepEqual(listEnvKeys(), ["API_KEY", "DB_HOST"]);
    assert.deepEqual(vi.mocked(readFileSync).mock.calls, [[ENV_PATH, "utf-8"]]);
  });

  it("excludes comments and empty lines", () => {
    givenEnvFile("# comment\n\nKEY=val\n\n# another\n");
    assert.deepEqual(listEnvKeys(), ["KEY"]);
  });

  it("returns empty array for missing file", () => {
    givenEnvFile(null);
    assert.deepEqual(listEnvKeys(), []);
  });

  it("returns empty array for empty file", () => {
    givenEnvFile("\n# just comments\n\n");
    assert.deepEqual(listEnvKeys(), []);
  });
});
